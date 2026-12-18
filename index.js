const crypto = require('crypto');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
admin.initializeApp();
const db = admin.firestore();

const SECRET = defineSecret('TELEBIRR_APP_SECRET');
const PRIV = defineSecret('TELEBIRR_PRIVATE_KEY');
const PUB = defineSecret('TELEBIRR_PUBLIC_KEY');
const region = 'europe-west1';
const E = process.env;

const pem = (k, t) => k.includes('BEGIN') ? k.replace(/\\n/g, '\n')
  : `-----BEGIN ${t}-----\n${k.match(/.{1,64}/g).join('\n')}\n-----END ${t}-----`;
const C = crypto.constants;
const toStr = o => {           // telebirr signing string: sorted k=v, biz_content flattened
  const f = {};
  for (const [k, v] of Object.entries(o)) {
    if (['sign', 'sign_type', 'header', 'refer_args'].includes(k) || v == null) continue;
    k === 'biz_content' ? Object.assign(f, v) : (f[k] = v);
  }
  return Object.keys(f).sort().map(k => `${k}=${f[k]}`).join('&');
};
const sign = s => crypto.sign('sha256', Buffer.from(s), {
  key: pem(PRIV.value(), 'PRIVATE KEY'), padding: C.RSA_PKCS1_PSS_PADDING, saltLength: C.RSA_PSS_SALTLEN_DIGEST
}).toString('base64');
const verify = o => { try { return crypto.verify('sha256', Buffer.from(toStr(o)), {
  key: pem(PUB.value(), 'PUBLIC KEY'), padding: C.RSA_PKCS1_PSS_PADDING, saltLength: C.RSA_PSS_SALTLEN_AUTO
}, Buffer.from(o.sign || '', 'base64')); } catch { return false; } };

async function post(path, body, headers = {}) {
  const r = await fetch(E.BASE_URL + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-APP-Key': E.FABRIC_APP_ID, ...headers },
    body: JSON.stringify(body) });
  return r.json();
}

exports.createOrder = onCall({ region, secrets: [SECRET, PRIV] }, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Seenuu qabda');
  const { auctionId, name, phone, amounts, inApp } = req.data || {};
  const list = [...new Set((Array.isArray(amounts) ? amounts : []).map(Number))];
  if (!/^[0-9]{10}$/.test(phone || '') || !String(name || '').trim() || String(name).length > 60
      || !list.length || list.length > 20 || list.some(n => !Number.isInteger(n) || n < 1 || n > 1000000))
    throw new HttpsError('invalid-argument', 'Odeeffannoon sirrii miti');

  const aRef = db.doc(`auctions/${String(auctionId)}`);
  const a = (await aRef.get()).data();
  if (!a || a.isClosed || a.isWinnerPublished || Date.now() >= a.endTime)
    throw new HttpsError('failed-precondition', 'Caalbaasiin cufameera');

  const total = Number(a.serviceFee) * list.length;
  const orderId = crypto.randomBytes(10).toString('hex');
  const batch = db.batch();
  batch.set(db.doc(`orders/${orderId}`), { auctionId: aRef.id, userId: req.auth.uid, total, status: 'unpaid', createdAt: Date.now() });
  list.forEach((amount, i) => batch.set(aRef.collection('bids').doc(), {
    userId: req.auth.uid, name: String(name).trim(), phone, amount, orderId, refId: orderId,
    status: 'unpaid', createdAt: Date.now() + i }));
  await batch.commit();

  const { token } = await post('/payment/v1/token', { appSecret: SECRET.value() });
  if (!token) throw new HttpsError('internal', 'Telebirr token hin argamne');
  const body = {
    timestamp: String(Math.floor(Date.now() / 1000)), nonce_str: crypto.randomBytes(16).toString('hex'),
    method: 'payment.preorder', version: '1.0',
    biz_content: { notify_url: E.NOTIFY_URL, appid: E.MERCHANT_APP_ID, merch_code: E.MERCH_CODE,
      merch_order_id: orderId, trade_type: inApp ? 'InApp' : 'Checkout', title: String(a.itemName).slice(0, 60),
      total_amount: total.toFixed(2), trans_currency: 'ETB', timeout_express: '120m',
      business_type: 'BuyGoods', payee_identifier: E.MERCH_CODE, payee_identifier_type: '04', payee_type: '5000',
      redirect_url: E.SITE_URL } };
  body.sign = sign(toStr(body)); body.sign_type = 'SHA256WithRSA';
  const pre = await post('/payment/v1/merchant/preOrder', body, { Authorization: token });
  const prepay = pre?.biz_content?.prepay_id;
  if (!prepay) { console.error(pre); throw new HttpsError('internal', 'Order uumuun hin danda\'amne'); }

  const m = { appid: E.MERCHANT_APP_ID, merch_code: E.MERCH_CODE, nonce_str: crypto.randomBytes(16).toString('hex'),
    prepay_id: prepay, timestamp: String(Math.floor(Date.now() / 1000)) };
  const raw = toStr(m).trim(), sg = sign(raw);
  return { orderId,
    rawRequest: `${raw}&sign=${sg}&sign_type=SHA256WithRSA`,
    checkoutUrl: `${E.WEB_BASE}${raw}&sign=${sg}&sign_type=SHA256WithRSA` };
});

exports.telebirrNotify = onRequest({ region, secrets: [PUB] }, async (req, res) => {
  const n = req.body || {};
  if (!verify(n)) return res.status(400).send('bad signature');
  if (n.trade_status !== 'Completed') return res.json({ code: 0, msg: 'ignored' });
  try {
    const oRef = db.doc(`orders/${n.merch_order_id}`);
    await db.runTransaction(async tx => {
      const o = await tx.get(oRef);
      if (!o.exists) throw new Error('order hin jiru');
      const d = o.data();
      if (d.status === 'paid') return;                         // idempotent
      if (Number(n.total_amount) !== d.total) throw new Error('hamma kaffaltii wal hin gitu');
      const bids = await tx.get(db.collection(`auctions/${d.auctionId}/bids`).where('orderId', '==', o.id));
      bids.forEach(b => tx.update(b.ref, { status: 'approved' }));
      tx.update(oRef, { status: 'paid', paymentOrderId: n.payment_order_id || null });
      tx.update(db.doc(`auctions/${d.auctionId}`), { bidCount: admin.firestore.FieldValue.increment(bids.size) });
    });
    res.json({ code: 0, msg: 'success' });
  } catch (e) { console.error(e); res.status(500).send('error'); }
});
