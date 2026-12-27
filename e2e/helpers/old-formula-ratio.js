// Maestro 的 JS 环境：造一款旧表单存下来的奶粉，“每 100 ml 冲好的奶用多少克粉”那一栏填的是 30（罐身写的是 30 ml 水兑 1 勺），
// 和一条三天前用它记的喂奶。新版表单存不出这样的数据，只能走接口。ACTION=delete 时把这两条删掉，不留给后面的流程。
// 三天前的一条瓶喂离别的喂奶都超过 8 小时，不参与下次喂奶的估算；今天的汇总和默认奶量也只看最近的。
const base = 'http://localhost:8787';
function call(path, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = http.request(`${base}${path}`, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify(body),
  });
  if (res.status >= 400) throw new Error(`${path} -> ${res.status} ${res.body}`);
  return json(res.body);
}
const admin = call('/v1/auth/login', null, { email: EMAIL, password: 'correct-horse-1' });
const suffix = `000000000000${RUN_ID}`.slice(-12);
const formulaId = `44444444-4444-4444-8444-${suffix}`;
const feedId = `55555555-5555-4555-8555-${suffix}`;
// 派星 1 段预置的数值（每 100 g），能量是 2113 kJ。
const values = {
  energyKcal: 2113 / 4.184,
  proteinG: 10.6,
  fatG: 27.3,
  carbsG: 52.5,
  calciumMg: 317,
  ironMg: 3.2,
  vitaminDUg: 12.9,
};
const per100ml = {};
Object.keys(values).forEach((key) => {
  per100ml[key] = (values[key] * 30) / 100;
});
const name = '旧表单的奶粉';
const deleted = typeof ACTION !== 'undefined' && ACTION === 'delete';
// 三天前的中午（按手机的时区算哪一天，差几个小时也还是三天前）。
const at = Date.now() - 3 * 24 * 3600000;
call('/v1/sync', admin.token, {
  cursor: 0,
  changes: [
    {
      id: formulaId,
      collection: 'event',
      data: {
        type: 'formula',
        name: name,
        presetId: 'biostime-paixing-1',
        basis: 'per100g',
        values: values,
        powderGPer100ml: 30,
      },
      deleted: deleted,
      updatedAt: Date.now(),
    },
    {
      id: feedId,
      collection: 'event',
      data: {
        type: 'feed',
        at: at,
        ml: 150,
        milkType: 'formula',
        formulaId: formulaId,
        formula: { name: name, per100ml: per100ml },
      },
      deleted: deleted,
      updatedAt: Date.now(),
    },
  ],
});
