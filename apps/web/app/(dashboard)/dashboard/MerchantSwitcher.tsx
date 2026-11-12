'use client';

import { useId } from 'react';
import { switchMerchantAction } from '../actions';
import styles from './shell.module.css';

interface Props {
  memberships: { merchant_id: string; merchant_name: string; role: string; active: boolean }[];
}

/** A user can belong to several merchants; the one chosen here scopes everything they see and do. */
export function MerchantSwitcher({ memberships }: Props) {
  const id = useId();
  const active = memberships.find((m) => m.active) ?? memberships[0];

  if (memberships.length < 2) {
    return <span className={styles.merchantName}>{active?.merchant_name}</span>;
  }

  return (
    <form action={switchMerchantAction} className={styles.switcher}>
      <label htmlFor={id} className="sr-only">
        Merchant
      </label>
      <select
        id={id}
        name="merchant_id"
        defaultValue={active?.merchant_id}
        className={styles.select}
        onChange={(event) => event.currentTarget.form?.requestSubmit()}
      >
        {memberships.map((m) => (
          <option key={m.merchant_id} value={m.merchant_id}>
            {m.merchant_name} ({m.role})
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit">Switch</button>
      </noscript>
    </form>
  );
}
