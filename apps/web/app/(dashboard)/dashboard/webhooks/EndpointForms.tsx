'use client';

import { useActionState, useEffect, useState } from 'react';
import { Alert } from '../../../../components/Alert';
import { Button } from '../../../../components/Button';
import { CopyButton } from '../../../../components/CopyButton';
import { Dialog } from '../../../../components/Dialog';
import { Field, SelectField } from '../../../../components/Field';
import { FormMessage } from '../../../../components/FormMessage';
import { useToast } from '../../../../components/Toast';
import { WEBHOOK_EVENT_TYPES } from '../../../../lib/providers';
import page from '../page.module.css';
import { createEndpointAction, rotateSecretAction, updateEndpointAction, type SecretState } from './actions';

export interface Endpoint {
  id: string;
  url: string;
  environment: string;
  events: string[];
  description: string | null;
  active: boolean;
  previous_secret_expires_at: string | null;
}

function EventChecks({ selected }: { selected: string[] }) {
  return (
    <fieldset className={page.checks}>
      <legend>Events (tick none to receive all)</legend>
      {WEBHOOK_EVENT_TYPES.map((type) => (
        <label key={type} className={page.check}>
          <input type="checkbox" name="events" value={type} defaultChecked={selected.includes(type)} /> {type}
        </label>
      ))}
    </fieldset>
  );
}

/** The signing secret is shown here once, then only this component's memory holds it until the dialog closes. */
function SecretShown({ secret, onClose, intro }: { secret: string; onClose: () => void; intro: string }) {
  return (
    <div className={page.stacked}>
      <Alert tone="warning">
        {intro} It is shown only once; copy it now and store it with your server&apos;s secrets.
      </Alert>
      <div className={page.secretBox}>
        <span>Signing secret</span>
        <span className={page.secretValue}>{secret}</span>
        <CopyButton value={secret} label="Copy secret" />
      </div>
      <Button onClick={onClose}>I have saved it</Button>
    </div>
  );
}

export function AddEndpoint({ defaultEnvironment }: { defaultEnvironment: 'live' | 'sandbox' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Add endpoint</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add a webhook endpoint">
        <AddForm defaultEnvironment={defaultEnvironment} onClose={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function AddForm({ defaultEnvironment, onClose }: { defaultEnvironment: 'live' | 'sandbox'; onClose: () => void }) {
  const [state, action, pending] = useActionState<SecretState, FormData>(createEndpointAction, {});
  if (state.secret) return <SecretShown secret={state.secret} onClose={onClose} intro="Endpoint created." />;
  const errors = state.fieldErrors ?? {};
  return (
    <form action={action} className={page.stacked} noValidate>
      <FormMessage state={state} />
      <Field
        label="URL"
        name="url"
        type="url"
        required
        placeholder="https://example.com/webhooks"
        defaultValue={state.values?.url}
        hint="Must be https and reachable from the internet."
        error={errors.url}
      />
      <SelectField label="Environment" name="environment" defaultValue={defaultEnvironment}>
        <option value="sandbox">Sandbox</option>
        <option value="live">Live</option>
      </SelectField>
      <Field
        label="Description (optional)"
        name="description"
        defaultValue={state.values?.description}
        error={errors.description}
      />
      <EventChecks selected={[]} />
      <Button type="submit" loading={pending}>
        Create endpoint
      </Button>
    </form>
  );
}

export function EditEndpoint({ endpoint }: { endpoint: Endpoint }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small variant="secondary" onClick={() => setOpen(true)}>
        Edit
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Edit endpoint">
        <EditForm endpoint={endpoint} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function EditForm({ endpoint, onDone }: { endpoint: Endpoint; onDone: () => void }) {
  const [state, action, pending] = useActionState(updateEndpointAction, {});
  const toast = useToast();
  useEffect(() => {
    if (state.notice) {
      toast.success(state.notice);
      onDone();
    }
  }, [state, toast, onDone]);
  const errors = state.fieldErrors ?? {};
  return (
    <form action={action} className={page.stacked} noValidate>
      <input type="hidden" name="id" value={endpoint.id} />
      <FormMessage state={state} />
      <Field
        label="URL"
        name="url"
        type="url"
        required
        defaultValue={state.values?.url ?? endpoint.url}
        error={errors.url}
      />
      <Field
        label="Description"
        name="description"
        defaultValue={state.values?.description ?? endpoint.description ?? ''}
        error={errors.description}
      />
      <EventChecks selected={endpoint.events} />
      <label className={page.check}>
        <input type="checkbox" name="active" defaultChecked={endpoint.active} /> Active (untick to pause deliveries)
      </label>
      <Button type="submit" loading={pending}>
        Save endpoint
      </Button>
    </form>
  );
}

export function RotateSecret({ endpoint }: { endpoint: Endpoint }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small variant="secondary" onClick={() => setOpen(true)}>
        Rotate secret
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Rotate the signing secret">
        <RotateForm endpoint={endpoint} onClose={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function RotateForm({ endpoint, onClose }: { endpoint: Endpoint; onClose: () => void }) {
  const [state, action, pending] = useActionState<SecretState, FormData>(rotateSecretAction, {});
  if (state.secret) {
    return (
      <SecretShown
        secret={state.secret}
        onClose={onClose}
        intro="New secret created. The old one keeps signing for 24 hours so you can switch over without missing events."
      />
    );
  }
  return (
    <form action={action} className={page.stacked}>
      <input type="hidden" name="id" value={endpoint.id} />
      <FormMessage state={state} />
      <p>
        A new secret replaces the current one for <span className={page.mono}>{endpoint.url}</span>. For 24 hours events
        carry both signatures.
      </p>
      <Button type="submit" loading={pending}>
        Create new secret
      </Button>
    </form>
  );
}
