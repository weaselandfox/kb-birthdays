// Minimal Slack Web API client for the bot token.

export function slackClient(token) {
  return async function call(method, params = {}) {
    const res = await fetch(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
      },
      body: new URLSearchParams(params),
    });
    const json = await res.json();
    if (!json.ok) throw new Error(`Slack ${method} failed: ${json.error}`);
    return json;
  };
}

async function paged(call, method, params, key) {
  const out = [];
  let cursor;
  do {
    const page = await call(method, { ...params, limit: '200', ...(cursor ? { cursor } : {}) });
    out.push(...page[key]);
    cursor = page.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return out;
}

// Active people (no bots, no deactivated accounts). Guests are flagged so the monthly check can
// leave them out of "members without a birthday".
export async function listPeople(call) {
  const members = await paged(call, 'users.list', {}, 'members');
  return members
    .filter((m) => !m.deleted && !m.is_bot && !m.is_app_user && m.id !== 'USLACKBOT')
    .map((m) => ({
      id: m.id,
      guest: Boolean(m.is_restricted || m.is_ultra_restricted),
      email: m.profile?.email, // only with the users:read.email permission
      label: m.profile?.real_name || m.real_name || m.profile?.display_name || m.name,
      names: [m.profile?.real_name, m.real_name, m.profile?.display_name, m.profile?.real_name_normalized]
        .filter(Boolean),
    }));
}

export async function generalChannel(call) {
  const channels = await paged(call, 'conversations.list', { types: 'public_channel', exclude_archived: 'true' }, 'channels');
  const general = channels.find((c) => c.is_general);
  if (!general) throw new Error('No #general channel found');
  return general.id;
}

export function post(call, channel, text) {
  return call('chat.postMessage', { channel, text, unfurl_links: 'false' });
}
