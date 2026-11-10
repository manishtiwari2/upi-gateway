// PreToolUse hook for Bash and PowerShell: blocks commands that break the project's safety rules.
// Exit 2 blocks the command and shows the reason to Claude, which should then ask the user.
import { readFileSync } from 'node:fs';

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const command = String(input.tool_input?.command ?? '');

// A `.env` file other than `.env.example`, and not node's `--env-file=` flag (which loads, never prints).
const ENV_FILE = /(^|[\s'"\\/=(])\.env(?![.\w-])/;
const withoutEnvFileFlag = command.replace(/--env-file[= ]\S+/g, '');

const RULES = [
  {
    test: (c) => /\bgit\s+add\b[^|;&]*?(\s|^)(-A|--all|\.|:\/|\*)(\s|$)/.test(c),
    reason: 'Stage files individually by name. `git add .`, `-A` and `--all` are not allowed.',
  },
  { test: (c) => /--no-verify\b/.test(c), reason: 'Do not skip git hooks (--no-verify).' },
  {
    test: (c) => /\bgit\s+push\b[^|;&]*\s(-f|--force|--force-with-lease)(\s|=|$)/.test(c),
    reason: 'Force pushes need explicit user approval. Ask the user and let them run it.',
  },
  {
    test: (c) => /\bgit\s+commit\b/.test(c) && /co-authored-by|generated with/i.test(c),
    reason: 'Commits must show only the user. Remove Co-Authored-By / "Generated with" lines.',
  },
  {
    test: () => ENV_FILE.test(withoutEnvFileFlag),
    reason: 'Commands may not touch .env files (secrets). Ask the user to check or change it themselves.',
  },
  {
    test: (c) =>
      /prisma[\\/]+migrations[\\/]+\d{14}_/.test(c) &&
      /(\bsed\s+-i|\brm\b|\bmv\b|>\s*\S|Set-Content|Remove-Item|Out-File)/.test(c),
    reason: 'Applied migrations are immutable. Create a new migration instead (see the new-migration skill).',
  },
  {
    test: (c) => /\bprisma\s+migrate\s+reset\b/.test(c) || /\bdocker\s+compose\b[^|;&]*\bdown\b[^|;&]*\s-v\b/.test(c),
    reason: 'This wipes the local database. Ask the user first.',
  },
];

for (const rule of RULES) {
  if (rule.test(command)) {
    process.stderr.write(`Blocked by project guard: ${rule.reason}\n`);
    process.exit(2);
  }
}
process.exit(0);
