import { randomUUID } from 'node:crypto';
import type {
  FamilyExport,
  MediaUrlsResponse,
  PublicShareResponse,
  SyncResponse,
} from '@xiaodouya/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { migrations } from '../src/db';
import {
  type App,
  backgroundTasks,
  call,
  join,
  newFamily,
  OBJECT_BYTES,
  openTestDb,
  type TestDb,
  upload,
} from './harness';

/**
 * 换尿布的细节和便便照片。照片的范围是 `record`：跟着记录的权限走，只看回忆的家人拿不到，
 * 不走公开 CDN，不进分享页。真实的 Postgres 和 S3 兼容服务，所有内容都是虚构的。
 */

let db: TestDb;
let app: App;

const HOUR = 3_600_000;
const FROM = Date.UTC(2026, 5, 14, 16);
const TO = FROM + 24 * HOUR;
const AT = FROM + 2 * HOUR;

beforeAll(async () => {
  db = await openTestDb('record_photos');
  app = createApp({
    sql: db.sql,
    config: db.config,
    background: backgroundTasks().background,
  });
});
afterAll(async () => {
  await db.close();
});

const urlOf = async (token: string, id: string, variant: string) => {
  const { json, status } = await call<MediaUrlsResponse>(app, 'POST', '/v1/media/urls', {
    token,
    body: { items: [{ id, variant }] },
  });
  expect(status).toBe(200);
  return json.urls[0]!;
};

const photoRef = (id: string) => ({
  id,
  kind: 'image',
  mime: 'image/jpeg',
  size: OBJECT_BYTES.length,
  hasThumb: true,
});

const diaper = (photos: unknown[]) => ({
  type: 'diaper',
  at: AT,
  kind: 'both',
  weeAmount: 'two',
  pooColor: 'golden',
  pooGreen: 'quarter',
  pooTexture: 'mushy',
  pooCurds: 'few',
  pooCurdSize: 'millet',
  photos,
  byName: '虚构的爸爸',
});

const push = async (
  token: string,
  id: string,
  data: unknown,
  options: { deleted?: boolean; updatedAt?: number } = {},
) => {
  const { status, json } = await call<SyncResponse>(app, 'POST', '/v1/sync', {
    token,
    body: {
      cursor: 0,
      changes: [
        {
          id,
          collection: 'event',
          data,
          deleted: options.deleted ?? false,
          updatedAt: options.updatedAt ?? Date.now(),
        },
      ],
    },
  });
  expect(status).toBe(200);
  return json;
};

const pull = async (token: string) => {
  const { status, json } = await call<SyncResponse>(app, 'POST', '/v1/sync', {
    token,
    body: { cursor: 0, changes: [] },
  });
  expect(status).toBe(200);
  return json.records;
};

const unreferenced = (id: string) =>
  db.sql<{ variant: string }[]>`
    SELECT variant FROM media WHERE id = ${id} AND unreferenced_at IS NOT NULL ORDER BY variant`;

describe('便便照片的上传和权限', () => {
  it('迁移放在最后：先部署的旧迁移顺序不变', () => {
    expect(migrations.at(-1)).toContain("'record'");
  });

  it('能记录的家人能传三个变体、能取链接；只看回忆的家人和别的家庭拿不到', async () => {
    const { admin } = await newFamily(app);
    const mom = await join(app, admin.token, 'caregiver', '虚构的妈妈');
    const grandma = await join(app, admin.token, 'viewer', '虚构的奶奶');
    const other = await newFamily(app);

    const id = await upload(app, mom.token, { scope: 'record' });
    await upload(app, mom.token, { id, scope: 'record', variant: 'thumb' });
    await upload(app, mom.token, { id, scope: 'record', variant: 'preview' });

    for (const variant of ['original', 'thumb', 'preview']) {
      const entry = await urlOf(admin.token, id, variant);
      expect(entry.url).toContain('X-Amz-Signature');
      const response = await fetch(entry.url!);
      expect(Buffer.from(await response.arrayBuffer()).equals(OBJECT_BYTES)).toBe(true);
      expect(await urlOf(grandma.token, id, variant)).toEqual({
        id,
        variant,
        url: null,
        expiresIn: 0,
      });
      expect((await urlOf(other.admin.token, id, variant)).url).toBeNull();
    }
  });

  it('只收图片：视频和 PDF 不能当成记录的照片传上来', async () => {
    const { admin } = await newFamily(app);
    for (const mime of ['video/mp4', 'application/pdf', 'audio/mp4']) {
      const refused = await call<{ error: { code: string } }>(app, 'POST', '/v1/media/upload-url', {
        token: admin.token,
        body: { id: randomUUID(), scope: 'record', variant: 'original', mime, size: 10 },
      });
      expect(refused.status).toBe(400);
      expect(refused.json.error.code).toBe('bad_type');
    }
  });

  it('只看回忆的家人不能上传', async () => {
    const { admin } = await newFamily(app);
    const grandma = await join(app, admin.token, 'viewer', '虚构的奶奶');
    const refused = await call(app, 'POST', '/v1/media/upload-url', {
      token: grandma.token,
      body: {
        id: randomUUID(),
        scope: 'record',
        variant: 'original',
        mime: 'image/jpeg',
        size: 10,
      },
    });
    expect(refused.status).toBe(403);
  });

  it('自带存储配了公开 CDN 时，记录的照片也不走公开地址', async () => {
    const { admin } = await newFamily(app);
    const saved = await call(app, 'PUT', '/v1/storage', {
      token: admin.token,
      body: {
        provider: 'other',
        endpoint: process.env.TEST_S3_ENDPOINT ?? 'http://localhost:59000',
        region: 'us-east-1',
        bucket: 'xiaodouya-dev',
        accessKeyId: 'devaccesskey',
        secretAccessKey: 'devsecretkey',
        publicBaseUrl: 'https://cdn.fictional.test',
      },
    });
    expect(saved.status).toBe(200);
    const record = await upload(app, admin.token, { scope: 'record' });
    const memory = await upload(app, admin.token);
    const entry = await urlOf(admin.token, record, 'original');
    expect(entry.url).not.toContain('cdn.fictional.test');
    expect(entry.url).toContain('X-Amz-Signature');
    // 回忆照旧走公开地址，说明上面不是因为没配上。
    expect((await urlOf(admin.token, memory, 'original')).url).toContain('cdn.fictional.test');
  });

  it('文件的范围定下来不能换：记录的照片不能改成回忆再发给只看回忆的家人', async () => {
    const { admin } = await newFamily(app);
    const id = await upload(app, admin.token, { scope: 'record' });
    const refused = await call(app, 'POST', '/v1/media/upload-url', {
      token: admin.token,
      body: { id, scope: 'memory', variant: 'thumb', mime: 'image/jpeg', size: 10 },
    });
    expect(refused.status).toBe(403);
  });
});

describe('带细节和照片的换尿布记录', () => {
  it('细节和照片原样同步给能看记录的家人，只看回忆的家人收不到这条记录', async () => {
    const { admin } = await newFamily(app);
    const mom = await join(app, admin.token, 'caregiver', '虚构的妈妈');
    const grandma = await join(app, admin.token, 'viewer', '虚构的奶奶');
    const photo = await upload(app, admin.token, { scope: 'record' });
    const id = randomUUID();
    const data = diaper([photoRef(photo)]);
    await push(admin.token, id, data);

    const seen = (await pull(mom.token)).find((r) => r.id === id);
    expect(seen?.data).toEqual(data);
    expect((await pull(grandma.token)).some((r) => r.id === id)).toBe(false);
  });

  it('删除记录后照片进入待清理，撤销后恢复；从记录里去掉照片也进入待清理', async () => {
    const { admin } = await newFamily(app);
    const photo = await upload(app, admin.token, { scope: 'record' });
    await upload(app, admin.token, { id: photo, scope: 'record', variant: 'thumb' });
    const id = randomUUID();
    const data = diaper([photoRef(photo)]);
    const t0 = Date.now();
    await push(admin.token, id, data, { updatedAt: t0 });
    expect(await unreferenced(photo)).toEqual([]);

    await push(admin.token, id, data, { deleted: true, updatedAt: t0 + 1000 });
    expect((await unreferenced(photo)).map((r) => r.variant)).toEqual(['original', 'thumb']);

    await push(admin.token, id, data, { updatedAt: t0 + 2000 });
    expect(await unreferenced(photo)).toEqual([]);

    const { photos: _photos, ...withoutPhotos } = data;
    await push(admin.token, id, withoutPhotos, { updatedAt: t0 + 3000 });
    expect((await unreferenced(photo)).map((r) => r.variant)).toEqual(['original', 'thumb']);
  });

  it('分享一天的页面不带细节，也拿不到照片的链接', async () => {
    const { admin, family } = await newFamily(app);
    const photo = await upload(app, admin.token, { scope: 'record' });
    await upload(app, admin.token, { id: photo, scope: 'record', variant: 'thumb' });
    await call(app, 'POST', '/v1/sync', {
      token: admin.token,
      body: {
        cursor: 0,
        changes: [
          {
            id: family.id,
            collection: 'baby',
            data: { name: '测试豆', birthAt: Date.UTC(2026, 5, 1) },
            deleted: false,
            updatedAt: Date.now(),
          },
        ],
      },
    });
    await push(admin.token, randomUUID(), diaper([photoRef(photo)]));
    const created = await call<{ token: string }>(app, 'POST', '/v1/shares', {
      token: admin.token,
      body: {
        fromAt: FROM,
        toAt: TO,
        timezone: 'Asia/Singapore',
        units: { volume: 'ml', temperature: 'c', weight: 'kg', length: 'cm' },
      },
    });
    expect(created.status).toBe(201);
    const opened = await call<PublicShareResponse>(app, 'POST', '/v1/public/share', {
      body: { token: created.json.token },
    });
    expect(opened.status).toBe(200);
    // 这一天确实有这条换尿布，但发出去的只有类型。
    expect(opened.text).toContain('"diaper"');
    for (const leaked of [photo, 'pooColor', 'golden', 'weeAmount', 'photos', 'pooCurds']) {
      expect(opened.text).not.toContain(leaked);
    }
  });

  it('导出：能看记录的家人导出里有这张照片，只看回忆的家人没有', async () => {
    const { admin } = await newFamily(app);
    const grandma = await join(app, admin.token, 'viewer', '虚构的奶奶');
    const photo = await upload(app, admin.token, { scope: 'record' });
    await push(admin.token, randomUUID(), diaper([photoRef(photo)]));
    const exportOf = async (token: string) => {
      const { status, json } = await call<FamilyExport>(app, 'GET', '/v1/family/export', { token });
      expect(status).toBe(200);
      return json.media.filter((m) => m.id === photo);
    };
    expect(await exportOf(admin.token)).toMatchObject([{ id: photo, scope: 'record' }]);
    expect(await exportOf(grandma.token)).toEqual([]);
  });
});
