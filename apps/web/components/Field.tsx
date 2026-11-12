import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import styles from './Field.module.css';

interface Shared {
  label: string;
  hint?: ReactNode;
  /** Message for this input. It is linked to the input for screen readers and marks it invalid. */
  error?: string;
}

function describe(base: string, hint: boolean, error: boolean) {
  return {
    hintId: `${base}-hint`,
    errorId: `${base}-error`,
    describedBy: [hint ? `${base}-hint` : '', error ? `${base}-error` : ''].filter(Boolean).join(' ') || undefined,
  };
}

function Notes({
  hint,
  error,
  hintId,
  errorId,
}: {
  hint?: ReactNode;
  error?: string;
  hintId: string;
  errorId: string;
}) {
  return (
    <>
      {hint ? (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      ) : null}
    </>
  );
}

export function Field({ label, hint, error, ...input }: Shared & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const { hintId, errorId, describedBy } = describe(id, Boolean(hint), Boolean(error));
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <input
        {...input}
        id={id}
        className={styles.input}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      <Notes hint={hint} error={error} hintId={hintId} errorId={errorId} />
    </div>
  );
}

export function SelectField({
  label,
  hint,
  error,
  children,
  ...select
}: Shared & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  const { hintId, errorId, describedBy } = describe(id, Boolean(hint), Boolean(error));
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <select
        {...select}
        id={id}
        className={styles.input}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      >
        {children}
      </select>
      <Notes hint={hint} error={error} hintId={hintId} errorId={errorId} />
    </div>
  );
}

export function TextareaField({ label, hint, error, ...area }: Shared & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  const { hintId, errorId, describedBy } = describe(id, Boolean(hint), Boolean(error));
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <textarea
        {...area}
        id={id}
        className={styles.input}
        style={{ minHeight: 96, paddingTop: 10, paddingBottom: 10 }}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      <Notes hint={hint} error={error} hintId={hintId} errorId={errorId} />
    </div>
  );
}
