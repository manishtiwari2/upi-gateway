import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Marked, type Tokens } from 'marked';
import type { Metadata } from 'next';
import styles from './guide.module.css';

export const metadata: Metadata = { title: 'Integration guide' };

/** The guide lives in the repo (docs/), so the dashboard and GitHub show the same text. next.config.ts traces it. */
const GUIDE_FILE = path.join(process.cwd(), '..', '..', 'docs', 'integration-guide.md');

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// Headings get ids so in-page links like #going-live-checklist work.
const markdown = new Marked({
  gfm: true,
  renderer: {
    heading(token: Tokens.Heading) {
      return `<h${token.depth} id="${slug(token.text)}">${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`;
    },
  },
});

let cached: Promise<string> | undefined;

/**
 * Our own markdown file only, never user input: that is why the HTML is used as is. Parsed once per server process.
 */
function guideHtml(): Promise<string> {
  cached ??= readFile(GUIDE_FILE, 'utf8').then((source) => markdown.parse(source, { async: true }));
  return cached;
}

export default async function GuidePage() {
  const html = await guideHtml();
  return <article className={styles.guide} dangerouslySetInnerHTML={{ __html: html }} />;
}
