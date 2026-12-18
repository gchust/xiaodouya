#!/usr/bin/env python3
"""在 App 和服务端之间模拟坏网络的 TCP 转发代理（只用标准库）。F-199 用它在模拟器上复现了
“爸爸记的妈妈看不到、要反复重开”：半开的连接上请求永远不回来。

用法（服务端换到 8788，App 照旧连 10.0.2.2:8787）：
  PORT=8788 pnpm dev:server
  python3 scripts/fault-proxy.py --listen 0.0.0.0:8787 --target 127.0.0.1:8788 --control 127.0.0.1:18898
  curl -s 127.0.0.1:18898/mode/blackhole   # 还有 /mode/forward、/mode/refuse、/status

  forward    双向转发。
  blackhole  所有开着的连接冻住，新连接接受但不转发也不回应。冻住的连接切回 forward 后也一直冻着：
             对应 NAT 表项被丢掉，客户端既收不到数据也收不到 FIN/RST，只能靠自己的时限。
  refuse     新连接直接 RST。已经在转发的（比如长轮询的 keep-alive 连接）照常转发，
             所以想造“传不上去”要用 blackhole 或飞行模式，refuse 挡不住复用的连接。

日志一行一个连接事件（OPEN/FREEZE/CLOSE），从不打印内容（里面有令牌）。冻住的连接从 OPEN 到
客户端 CLOSE 的时间就是客户端的时限。
"""
import argparse
import asyncio
import json
import socket
import struct
import sys
import time

MODES = ("forward", "blackhole", "refuse")


def log(msg):
    ts = time.strftime("%H:%M:%S") + f".{int(time.time() * 1000) % 1000:03d}"
    print(f"{ts} {msg}", flush=True)


def hostport(s):
    host, _, port = s.rpartition(":")
    return host or "0.0.0.0", int(port)


class Conn:
    def __init__(self, cid, peer, cr, cw):
        self.cid = cid
        self.peer = peer
        self.cr, self.cw = cr, cw
        self.ur = self.uw = None
        self.frozen_epoch = None
        self.closed = False
        self.up_bytes = 0
        self.down_bytes = 0

    @property
    def frozen(self):
        return self.frozen_epoch is not None


class Proxy:
    def __init__(self, target):
        self.target = target
        self.mode = "forward"
        self.epoch = 0
        self.conns = {}
        self.next_id = 1

    # ---- mode control -------------------------------------------------
    def set_mode(self, mode):
        prev = self.mode
        self.mode = mode
        if mode == "blackhole" and prev != "blackhole":
            self.epoch += 1
            for c in list(self.conns.values()):
                if not c.frozen:
                    self.freeze(c, "mode->blackhole")
        log(f"MODE {prev} -> {mode} (epoch={self.epoch}, open={len(self.conns)})")

    def freeze(self, c, why):
        c.frozen_epoch = self.epoch
        log(f"FREEZE conn#{c.cid} {c.peer} epoch={self.epoch} ({why})")

    def status(self):
        frozen = sum(1 for c in self.conns.values() if c.frozen)
        return {
            "mode": self.mode,
            "epoch": self.epoch,
            "open": len(self.conns),
            "frozen": frozen,
            "forwarding": len(self.conns) - frozen,
        }

    # ---- data path ----------------------------------------------------
    def close(self, c, why):
        if c.closed:
            return
        c.closed = True
        self.conns.pop(c.cid, None)
        for w in (c.cw, c.uw):
            if w is not None:
                try:
                    w.close()
                except Exception:
                    pass
        tag = f" frozen_epoch={c.frozen_epoch}" if c.frozen else ""
        log(f"CLOSE conn#{c.cid} {c.peer} ({why}) up={c.up_bytes}B down={c.down_bytes}B{tag} open={len(self.conns)}")

    async def handle_client(self, cr, cw):
        peer = cw.get_extra_info("peername")
        peer = f"{peer[0]}:{peer[1]}" if peer else "?"
        cid = self.next_id
        self.next_id += 1

        if self.mode == "refuse":
            sock = cw.get_extra_info("socket")
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            except Exception:
                pass
            cw.transport.abort()
            log(f"REFUSE conn#{cid} {peer} (RST)")
            return

        c = Conn(cid, peer, cr, cw)
        self.conns[cid] = c
        log(f"OPEN conn#{cid} {peer} mode={self.mode} open={len(self.conns)}")

        if self.mode == "blackhole":
            self.freeze(c, "accepted during blackhole")
            await self.pump(c, cr, None, "up")
            return

        try:
            c.ur, c.uw = await asyncio.open_connection(*self.target)
        except Exception as e:
            self.close(c, f"upstream connect failed: {type(e).__name__}")
            return
        await asyncio.gather(
            self.pump(c, cr, c.uw, "up"),
            self.pump(c, c.ur, cw, "down"),
        )

    async def pump(self, c, reader, writer, direction):
        """direction 'up' = client->target, 'down' = target->client."""
        try:
            while True:
                data = await reader.read(65536)
                if not data:
                    break
                if c.frozen or writer is None or c.closed:
                    continue  # discard: frozen connections never relay again
                if direction == "up":
                    c.up_bytes += len(data)
                else:
                    c.down_bytes += len(data)
                writer.write(data)
                await writer.drain()
        except (ConnectionError, OSError) as e:
            if direction == "up" or not c.frozen:
                self.close(c, f"{direction} error {type(e).__name__}")
                return
        # EOF on this side
        if direction == "up":
            if c.frozen or writer is None:
                self.close(c, "client closed")
            else:
                try:
                    writer.write_eof()
                except Exception:
                    self.close(c, "client closed")
        else:
            if c.frozen:
                # Client must never see the FIN; drop only the upstream half.
                if c.uw is not None:
                    try:
                        c.uw.close()
                    except Exception:
                        pass
                log(f"UPSTREAM-EOF conn#{c.cid} (frozen, client kept hanging)")
            else:
                self.close(c, "upstream closed")

    # ---- control server ----------------------------------------------
    async def handle_control(self, r, w):
        try:
            line = (await asyncio.wait_for(r.readline(), 5)).decode("latin-1")
            while (await asyncio.wait_for(r.readline(), 5)) not in (b"\r\n", b"\n", b""):
                pass
            parts = line.split()
            path = parts[1] if len(parts) >= 2 else "/"
            code = 200
            if path.startswith("/mode/") and path[6:] in MODES:
                self.set_mode(path[6:])
                body = self.status()
            elif path == "/status":
                body = self.status()
            else:
                code = 404
                body = {"error": "use /mode/forward|blackhole|refuse or /status"}
            payload = (json.dumps(body) + "\n").encode()
            w.write(
                f"HTTP/1.1 {code} {'OK' if code == 200 else 'Not Found'}\r\n"
                f"Content-Type: application/json\r\nContent-Length: {len(payload)}\r\n"
                f"Connection: close\r\n\r\n".encode() + payload
            )
            await w.drain()
        except Exception:
            pass
        finally:
            w.close()


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--listen", required=True)
    ap.add_argument("--target", required=True)
    ap.add_argument("--control", required=True)
    ap.add_argument("--mode", default="forward", choices=MODES)
    a = ap.parse_args()

    p = Proxy(hostport(a.target))
    p.mode = a.mode
    srv = await asyncio.start_server(p.handle_client, *hostport(a.listen), reuse_address=True)
    ctl = await asyncio.start_server(p.handle_control, *hostport(a.control), reuse_address=True)
    log(f"proxy listen={a.listen} target={a.target} control={a.control} mode={p.mode}")
    async with srv, ctl:
        await asyncio.gather(srv.serve_forever(), ctl.serve_forever())


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(0)
