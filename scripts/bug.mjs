#!/usr/bin/env node
const BASE = process.env.API_URL || 'http://localhost:4000';
const [, , cmd = 'status', ...args] = process.argv;

async function main() {
  if (cmd === 'status' || cmd === 'list') {
    const res = await fetch(`${BASE}/api/__bug_switch`);
    console.log(await res.json());
    return;
  }
  let body;
  if (cmd === 'off' || cmd === 'clear' || cmd === 'reset') {
    body = { reset: true };
  } else if (cmd === 'on' && args.length > 0) {
    body = args.length === 1 ? { enable: args[0] } : { bugs: args };
  } else if (cmd === 'disable' && args[0]) {
    body = { disable: args[0] };
  } else {
    console.error('Usage: node scripts/bug.mjs [status | on <bugId...> | disable <bugId> | off]');
    process.exit(1);
  }
  const res = await fetch(`${BASE}/api/__bug_switch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  console.log(await res.json());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
