import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const callback = readFileSync(new URL("../handlers/payments/mpesa/bot-shop-callback.js", import.meta.url), "utf8");
const fulfillment = readFileSync(new URL("../supabase/migrations/202611120018_bot_auto_mpesa_fulfillment.sql", import.meta.url), "utf8");

test("standalone bot fulfillment rejects missing or mismatched callback payment details", () => {
  const receiptCheck = callback.indexOf('if(!receipt||!Number.isFinite(amount)||amount!==Number(order.amount_kes)||!paidPhone||paidPhone!==expectedPhone)');
  const darajaCheck = callback.indexOf('stkpushquery/v1/query');
  const rpcCall = callback.indexOf('db.rpc("fulfill_standalone_bot_order"');
  assert.notEqual(receiptCheck, -1);
  assert.ok(receiptCheck < darajaCheck && darajaCheck < rpcCall, "payment fields and Daraja confirmation must precede license issuance");
  assert.match(callback, /status:"PAYMENT_REVIEW"/);
});

test("database fulfillment locks the order and permits only payable/review states", () => {
  assert.match(fulfillment, /select \* into o from public\.bot_license_orders where id=p_order_id for update/i);
  assert.match(fulfillment, /o\.status not in \('PAYMENT_PROCESSING','PENDING_PAYMENT','PAYMENT_REVIEW'\)/i);
  assert.match(fulfillment, /round\(o\.amount_kes,2\) <> round\(p_amount,2\)/i);
  assert.match(fulfillment, /o\.payment_phone is not null and o\.payment_phone <> p_phone/i);
});

test("a payment receipt cannot fulfill two standalone bot orders", () => {
  assert.match(fulfillment, /mpesa_receipt_number\s*=\s*p_receipt and id<>p_order_id/i);
  assert.match(fulfillment, /create unique index if not exists bot_license_orders_receipt_uidx/i);
});

test("license and email outbox are created atomically with order fulfillment", () => {
  const licenseInsert = fulfillment.indexOf("insert into public.bot_licenses");
  const outboxInsert = fulfillment.indexOf("insert into public.bot_license_delivery_outbox");
  const completed = fulfillment.indexOf("status='FULFILLED',fulfilled_at=now()");
  assert.ok(licenseInsert > -1 && outboxInsert > licenseInsert && completed > outboxInsert);
});

test("late mismatched callbacks cannot downgrade an already fulfilled order", () => {
  const mismatchBranch = callback.indexOf('Callback payment details did not match expected amount or phone');
  const guardedUpdate = callback.indexOf('.in("status",["PENDING_PAYMENT","PAYMENT_PROCESSING","PAYMENT_REVIEW"])', mismatchBranch);
  assert.notEqual(mismatchBranch, -1);
  assert.ok(guardedUpdate > mismatchBranch, "mismatch review update must be restricted to non-fulfilled payment states");
});
