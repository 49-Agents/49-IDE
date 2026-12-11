// ─── Settings Account Card ────────────────────────────────────────────────
// The card at the top of the settings modal. On the hosted relay it shows who
// is signed in, their plan, and a way to sign out. A self-hosted instance has
// none of those: one identity is provisioned automatically, there is no plan,
// and signing out only clears the cookie before the same identity is minted
// again on the next request. So local mode says what it is instead.
//
// Pure string building, no DOM, so both shapes can be pinned by a node test.
// The hosted markup is kept exactly as it was, indentation included, because
// it is spliced into the modal's template literal.

export function accountCardHtml({ localMode, user = {} } = {}) {
  // A self-hosted instance linked to a cloud account (/auth/cloud-login) does
  // have a real identity, so it keeps the account card; only the automatic
  // local user, which has no login, is replaced.
  if (localMode && !user.login) {
    return `<div style="background:var(--ink-03);border:1px solid var(--ink-06);border-radius:8px;padding:14px;margin-bottom:16px;">
      <div style="font-size:14px;font-weight:400;">Self-hosted</div>
      <div style="font-size:12px;color:var(--text-muted);line-height:1.4;margin-top:2px;">Running in local mode on this server. No account or sign-in.</div>
    </div>`;
  }
  return `<div style="background:var(--ink-03);border:1px solid var(--ink-06);border-radius:8px;padding:14px;margin-bottom:16px;">
      <div style="display:flex;align-items:center;gap:12px;">
        ${user.avatar ? `<img src="${user.avatar}" style="width:40px;height:40px;border-radius:50%;border:1px solid var(--ink-10);" alt="">` : '<div style="width:40px;height:40px;border-radius:50%;background:rgba(var(--accent-rgb),0.3);display:flex;align-items:center;justify-content:center;font-size:18px;">U</div>'}
        <div style="flex:1;min-width:0;">
          <div style="font-size:14px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${user.name || 'User'}</div>
          <div style="font-size:12px;color:var(--text-muted);">@${user.login || 'unknown'} &middot; <span style="color:${user.tier === 'poweruser' ? '#e0a0ff' : user.tier === 'pro' ? 'var(--status-ok)' : user.tier === 'team' ? 'var(--status-info)' : 'var(--text-muted)'};text-transform:uppercase;font-size:10px;letter-spacing:0.5px;">${user.tier || 'free'}</span></div>
        </div>
        <button id="settings-logout-btn" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:var(--status-danger);font-size:11px;padding:5px 12px;border-radius:6px;cursor:pointer;font-family:inherit;white-space:nowrap;">Logout</button>
      </div>
    </div>`;
}
