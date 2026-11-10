// PostToolUse hook: formats the file Claude just edited with the project's Prettier.
// Respects .prettierignore. Exit 0 = fine; exit 2 = tell Claude the file has a syntax error.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const FORMATTABLE = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.css', '.yml', '.yaml']);

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const projectDir = resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
const filePath = input.tool_input?.file_path;

if (!filePath || !FORMATTABLE.has(extname(filePath).toLowerCase()) || !existsSync(filePath)) process.exit(0);
// Only files inside this project.
if (relative(projectDir, resolve(filePath)).startsWith('..')) process.exit(0);

const prettier = createRequire(join(projectDir, 'package.json'))('prettier');
const info = await prettier.getFileInfo(filePath, { ignorePath: join(projectDir, '.prettierignore') });
if (info.ignored || !info.inferredParser) process.exit(0);

const source = readFileSync(filePath, 'utf8');
try {
  const options = { ...(await prettier.resolveConfig(filePath)), filepath: filePath };
  const formatted = await prettier.format(source, options);
  if (formatted !== source) writeFileSync(filePath, formatted);
} catch (error) {
  process.stderr.write(
    `Prettier could not format ${relative(projectDir, filePath)}: ${error.message.split('\n')[0]}\n`,
  );
  process.exit(2);
}
