import { revalidatePath } from 'next/cache';
import { assertSameOrigin } from './csrf';
import { failure, type FormState } from './form';

/**
 * Runs one dashboard mutation the same way every time: refuse cross-site requests, call the API, show the
 * API's own error if it refuses (role, limit, validation), and refresh the pages that show the changed data.
 * `redirect()` and other framework signals pass through `failure`, which only handles API errors.
 */
export async function perform(
  run: () => Promise<unknown>,
  options: { notice: string; refresh: string[]; values?: Record<string, string> },
): Promise<FormState> {
  await assertSameOrigin();
  try {
    await run();
  } catch (error) {
    return failure(error, options.values);
  }
  for (const path of options.refresh) revalidatePath(path);
  return { notice: options.notice };
}
