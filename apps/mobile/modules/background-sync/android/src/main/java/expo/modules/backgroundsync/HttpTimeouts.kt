package expo.modules.backgroundsync

import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient

/**
 * RN 给 `fetch`（expo/fetch 和 XHR 都从 `OkHttpClientProvider.createClient` 拿客户端）的 OkHttp
 * 连接、读、写都不超时。半开的连接（换网络、熄屏后被运营商或路由器掐掉，手机不知道）上的请求就一直不回来。
 * HTTP/2 下更糟：同一个服务器的请求都复用这一条连接，JS 那边放弃了重发，新请求还是挂在它上面。
 *
 * - 读超时让卡住的流失败；HTTP/2 的流超时后 OkHttp 会 ping 一下，连接没回应就不再复用。
 * - ping 让 HTTP/2 连接断了能被发现，不用等内核十几分钟后放弃重传。
 * - 读超时要比长轮询挂着的时间长（服务端 25 秒，`/v1/sync/wait` 期间没有字节）。
 *
 * 不带磁盘缓存：原来的 `createClient(context)` 带 10 MB 的 `cache/http-cache`，接口响应会落盘（F-135），
 * 那边靠 no-store 和删目录挡着，这里干脆不要。
 * 上传（expo-file-system 用 `createClientBuilder()`）和下载（自己的客户端）不经过这里。
 */
object HttpTimeouts {
  private const val CONNECT_SECONDS = 15L
  private const val READ_SECONDS = 40L
  private const val WRITE_SECONDS = 30L
  private const val PING_SECONDS = 20L

  fun install() {
    OkHttpClientProvider.setOkHttpClientFactory(
      object : OkHttpClientFactory {
        override fun createNewNetworkModuleClient(): OkHttpClient =
          OkHttpClientProvider.createClientBuilder()
            .connectTimeout(CONNECT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(READ_SECONDS, TimeUnit.SECONDS)
            .writeTimeout(WRITE_SECONDS, TimeUnit.SECONDS)
            .pingInterval(PING_SECONDS, TimeUnit.SECONDS)
            .build()
      },
    )
  }
}
