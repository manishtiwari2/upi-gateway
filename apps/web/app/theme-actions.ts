'use server';

import { revalidatePath } from 'next/cache';
import { assertSameOrigin } from '../lib/server/csrf';
import { field } from '../lib/server/form';
import { setTheme, THEMES, type Theme } from '../lib/server/session';

/** Saves the colour theme in a cookie; the root layout reads it on the next render (no inline script needed). */
export async function setThemeAction(form: FormData): Promise<void> {
  await assertSameOrigin();
  const value = field(form, 'theme') as Theme;
  await setTheme(THEMES.includes(value) ? value : 'light');
  revalidatePath('/', 'layout');
}
