'use client';

import { useActionState, useState } from 'react';
import { Alert } from '../../../../components/Alert';
import { Button } from '../../../../components/Button';
import { CopyButton } from '../../../../components/CopyButton';
import { Dialog } from '../../../../components/Dialog';
import { SelectField } from '../../../../components/Field';
import { FormMessage } from '../../../../components/FormMessage';
import page from '../page.module.css';
import { createKeyAction, type NewKeyState } from './actions';

export function CreateKey({ defaultEnvironment }: { defaultEnvironment: 'live' | 'sandbox' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Create API key</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="API key">
        {/* Rendered only while the dialog is open, so the secret leaves memory when it closes. */}
        <KeyForm defaultEnvironment={defaultEnvironment} onClose={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function KeyForm({ defaultEnvironment, onClose }: { defaultEnvironment: 'live' | 'sandbox'; onClose: () => void }) {
  const [state, action, pending] = useActionState<NewKeyState, FormData>(createKeyAction, {});

  if (state.created) {
    return (
      <div className={page.stacked}>
        <Alert tone="warning">
          Copy your secret now. It is shown only once: we store just a fingerprint, so we cannot show it again. Keep it
          somewhere safe, like your server&apos;s environment settings.
        </Alert>
        <div className={page.secretBox}>
          <span>Key (sent as X-Api-Key)</span>
          <span className={page.secretValue}>{state.created.key}</span>
          <CopyButton value={state.created.key} label="Copy key" />
        </div>
        <div className={page.secretBox}>
          <span>Secret (sent as X-Api-Secret)</span>
          <span className={page.secretValue}>{state.created.secret}</span>
          <CopyButton value={state.created.secret} label="Copy secret" />
        </div>
        <Button onClick={onClose}>I have saved it</Button>
      </div>
    );
  }

  return (
    <form action={action} className={page.stacked}>
      <FormMessage state={state} />
      <SelectField
        label="Environment"
        name="environment"
        defaultValue={defaultEnvironment}
        hint="Sandbox keys make test orders. Live keys need an approved business and a verified email."
      >
        <option value="sandbox">Sandbox</option>
        <option value="live">Live</option>
      </SelectField>
      <Button type="submit" loading={pending}>
        Create key
      </Button>
    </form>
  );
}
