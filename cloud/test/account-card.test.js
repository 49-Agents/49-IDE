import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { accountCardHtml } from '../src-client/modules/account-card.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The settings modal opens with an account card. On the hosted relay that is
 * a real account: avatar, handle, plan and a Logout button. A self-hosted
 * instance has no account, no plan and nothing to sign out of, yet it showed
 * the same card filled with placeholders ('U', '@unknown', 'PRO', 'Logout').
 * Local mode now gets a plain statement instead; hosted mode must not change.
 */

// Rendered from the card template in settings.js as it was before the card
// moved into its own module. Hosted users must get these bytes exactly.
const HOSTED_BEFORE = [
  [{}, `<div style="background:var(--ink-03);border:1px solid var(--ink-06);border-radius:8px;padding:14px;margin-bottom:16px;">
      <div style="display:flex;align-items:center;gap:12px;">
        <div style="width:40px;height:40px;border-radius:50%;background:rgba(var(--accent-rgb),0.3);display:flex;align-items:center;justify-content:center;font-size:18px;">U</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:14px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">User</div>
          <div style="font-size:12px;color:var(--text-muted);">@unknown &middot; <span style="color:var(--text-muted);text-transform:uppercase;font-size:10px;letter-spacing:0.5px;">free</span></div>
        </div>
        <button id="settings-logout-btn" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:var(--status-danger);font-size:11px;padding:5px 12px;border-radius:6px;cursor:pointer;font-family:inherit;white-space:nowrap;">Logout</button>
      </div>
    </div>`],
  [{ name: 'Ada Lovelace', login: 'ada', avatar: 'https://example.com/a.png', tier: 'pro' }, `<div style="background:var(--ink-03);border:1px solid var(--ink-06);border-radius:8px;padding:14px;margin-bottom:16px;">
      <div style="display:flex;align-items:center;gap:12px;">
        <img src="https://example.com/a.png" style="width:40px;height:40px;border-radius:50%;border:1px solid var(--ink-10);" alt="">
        <div style="flex:1;min-width:0;">
          <div style="font-size:14px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Ada Lovelace</div>
          <div style="font-size:12px;color:var(--text-muted);">@ada &middot; <span style="color:var(--status-ok);text-transform:uppercase;font-size:10px;letter-spacing:0.5px;">pro</span></div>
        </div>
        <button id="settings-logout-btn" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:var(--status-danger);font-size:11px;padding:5px 12px;border-radius:6px;cursor:pointer;font-family:inherit;white-space:nowrap;">Logout</button>
      </div>
    </div>`],
  [{ name: 'Grace', login: 'grace@example.com', tier: 'poweruser' }, `<div style="background:var(--ink-03);border:1px solid var(--ink-06);border-radius:8px;padding:14px;margin-bottom:16px;">
      <div style="display:flex;align-items:center;gap:12px;">
        <div style="width:40px;height:40px;border-radius:50%;background:rgba(var(--accent-rgb),0.3);display:flex;align-items:center;justify-content:center;font-size:18px;">U</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:14px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Grace</div>
          <div style="font-size:12px;color:var(--text-muted);">@grace@example.com &middot; <span style="color:#e0a0ff;text-transform:uppercase;font-size:10px;letter-spacing:0.5px;">poweruser</span></div>
        </div>
        <button id="settings-logout-btn" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:var(--status-danger);font-size:11px;padding:5px 12px;border-radius:6px;cursor:pointer;font-family:inherit;white-space:nowrap;">Logout</button>
      </div>
    </div>`],
  [{ name: 'T', login: 't', tier: 'team' }, `<div style="background:var(--ink-03);border:1px solid var(--ink-06);border-radius:8px;padding:14px;margin-bottom:16px;">
      <div style="display:flex;align-items:center;gap:12px;">
        <div style="width:40px;height:40px;border-radius:50%;background:rgba(var(--accent-rgb),0.3);display:flex;align-items:center;justify-content:center;font-size:18px;">U</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:14px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">T</div>
          <div style="font-size:12px;color:var(--text-muted);">@t &middot; <span style="color:var(--status-info);text-transform:uppercase;font-size:10px;letter-spacing:0.5px;">team</span></div>
        </div>
        <button id="settings-logout-btn" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:var(--status-danger);font-size:11px;padding:5px 12px;border-radius:6px;cursor:pointer;font-family:inherit;white-space:nowrap;">Logout</button>
      </div>
    </div>`],
];

test('hosted mode renders the account card exactly as before', () => {
  for (const [user, expected] of HOSTED_BEFORE) {
    assert.equal(accountCardHtml({ localMode: false, user }), expected);
  }
});

test('hosted mode keeps the Logout button', () => {
  assert.match(accountCardHtml({ localMode: false, user: {} }), /id="settings-logout-btn"/);
});

// The identity local mode provisions by itself: a name, a tier, no login.
const LOCAL_USERS = [{}, { name: 'Local User', login: null, tier: 'pro' }];

test('local mode shows no account identity, tier or Logout', () => {
  for (const user of LOCAL_USERS) {
    const html = accountCardHtml({ localMode: true, user });
    assert.doesNotMatch(html, /settings-logout-btn|Logout/);
    assert.doesNotMatch(html, /@unknown|Local User|<img/);
    assert.doesNotMatch(html, />U</);
    assert.doesNotMatch(html, /\bpro\b|poweruser|team|free/i);
    assert.match(html, /Self-hosted/);
    assert.match(html, /No account or sign-in\./);
  }
});

test('a local instance linked to a cloud account keeps its account card', () => {
  for (const [user, expected] of HOSTED_BEFORE) {
    if (!user.login) continue;
    assert.equal(accountCardHtml({ localMode: true, user }), expected);
  }
});

test('local mode keeps the card container, so the modal rhythm is unchanged', () => {
  const container = accountCardHtml({ localMode: false, user: {} }).split('\n')[0];
  assert.equal(accountCardHtml({ localMode: true, user: {} }).split('\n')[0], container);
});

test('settings.js asks the mode and tolerates a card with no Logout button', () => {
  const src = readFileSync(join(here, '..', 'src-client', 'modules', 'settings.js'), 'utf-8');
  assert.match(src, /accountCardHtml\(\{ localMode: isLocalMode\(\), user \}\)/);
  assert.doesNotMatch(src, /getElementById\(.settings-logout-btn.\)\.addEventListener/);
});
