import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertWhatsAppMessageType,
  whatsappConfig,
  whatsappApprovalPolicy,
  parseWhatsAppDecision,
  isOptOutKeyword,
} from '../src/whatsapp-approval.mjs';

const approver = { bound: true, consented: true, maxRiskTier: 'medium' };
const onConfig = whatsappConfig({
  WHATSAPP_ENABLED: 'true',
  WHATSAPP_MODE: 'digest',
  META_WA_APP_SECRET: 'x', META_WA_VERIFY_TOKEN: 'y', META_WA_ACCESS_TOKEN: 'z',
});

test('reports can never use the WhatsApp sender', () => {
  assert.throws(() => assertWhatsAppMessageType('weekly_report'));
  assert.equal(assertWhatsAppMessageType('approval_digest'), 'approval_digest');
});

test('config fails closed by default', () => {
  assert.equal(whatsappConfig({}).canSend, false);
  assert.equal(whatsappConfig({ WHATSAPP_ENABLED: 'true' }).canSend, false);
  assert.equal(onConfig.canSend, true);
});

test('policy: disabled, unbound, high-risk, no opt-in all deny', () => {
  assert.equal(whatsappApprovalPolicy({ config: whatsappConfig({}), approver }).allowed, false);
  assert.equal(whatsappApprovalPolicy({ config: onConfig, approver: { bound: false } }).allowed, false);
  assert.equal(whatsappApprovalPolicy({ config: onConfig, approver, toolRisk: 'high' }).allowed, false);
  assert.equal(whatsappApprovalPolicy({
    config: onConfig, approver: { ...approver, consented: false }, instant: true,
  }).reason, 'no_opt_in');
});

test('policy: long payload gets PWA link only, no approve button', () => {
  const short = whatsappApprovalPolicy({ config: onConfig, approver, renderedPayloadChars: 200 });
  assert.equal(short.approveButton, true);
  const long = whatsappApprovalPolicy({ config: onConfig, approver, renderedPayloadChars: 2000 });
  assert.equal(long.allowed, true);
  assert.equal(long.approveButton, false);
  assert.equal(long.pwaLinkOnly, true);
});

test('free-text yes never executes; button nonce does', () => {
  assert.equal(parseWhatsAppDecision({ text: { body: 'yes' } }), null);
  assert.deepEqual(
    parseWhatsAppDecision({ interactive: { button_reply: { id: 'ogb:v1:abcdefghijklmnop' } } }),
    { nonce: 'abcdefghijklmnop' },
  );
});

test('opt-out keywords suppress', () => {
  assert.equal(isOptOutKeyword('STOP'), true);
  assert.equal(isOptOutKeyword('approvals'), false);
});
