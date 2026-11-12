'use client';

import { useActionState, useEffect, useState } from 'react';
import { Button } from '../../../../components/Button';
import { ConfirmButton } from '../../../../components/ConfirmButton';
import { Field, SelectField } from '../../../../components/Field';
import { FormMessage } from '../../../../components/FormMessage';
import { useToast } from '../../../../components/Toast';
import page from '../page.module.css';
import { changeRoleAction, inviteAction, removeMemberAction, revokeInviteAction } from './actions';

const ROLES = [
  { value: 'owner', label: 'Owner: everything, including the team' },
  { value: 'developer', label: 'Developer: API keys, webhooks, settings' },
  { value: 'support', label: 'Support: orders and UTR review' },
];

export function InviteForm() {
  const [state, action, pending] = useActionState(inviteAction, {});
  const toast = useToast();
  useEffect(() => {
    if (state.notice) toast.success(state.notice);
  }, [state, toast]);
  const errors = state.fieldErrors ?? {};
  return (
    <form key={state.notice ? 'sent' : 'draft'} action={action} className={page.filters} noValidate>
      {state.error ? (
        <div style={{ gridColumn: '1 / -1' }}>
          <FormMessage state={{ error: state.error }} />
        </div>
      ) : null}
      <Field
        label="Email"
        name="email"
        type="email"
        required
        defaultValue={state.notice ? '' : state.values?.email}
        error={errors.email}
      />
      <SelectField label="Role" name="role" defaultValue={state.values?.role ?? 'support'} error={errors.role}>
        {ROLES.map((role) => (
          <option key={role.value} value={role.value}>
            {role.label}
          </option>
        ))}
      </SelectField>
      <div>
        <Button type="submit" loading={pending}>
          Send invite
        </Button>
      </div>
    </form>
  );
}

/** A role picker per member. Changing it asks for a click on Save, so a slip of the mouse does nothing. */
export function RoleForm({ userId, role }: { userId: string; role: string }) {
  const [state, action, pending] = useActionState(changeRoleAction, {});
  const [value, setValue] = useState(role);
  const toast = useToast();
  useEffect(() => {
    if (state.notice) toast.success(state.notice);
    if (state.error) toast.error(state.error);
  }, [state, toast]);

  return (
    <form action={action} className={page.actions}>
      <input type="hidden" name="user_id" value={userId} />
      <SelectField
        label="Role"
        aria-label="Role"
        name="role"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      >
        {ROLES.map((r) => (
          <option key={r.value} value={r.value}>
            {r.value}
          </option>
        ))}
      </SelectField>
      <Button type="submit" small variant="secondary" disabled={value === role} loading={pending}>
        Save
      </Button>
    </form>
  );
}

export function RemoveMember({ userId, name }: { userId: string; name: string }) {
  return (
    <ConfirmButton
      small
      danger
      label="Remove"
      title={`Remove ${name}?`}
      confirmLabel="Remove member"
      action={removeMemberAction}
      hidden={{ user_id: userId }}
    >
      <p>{name} loses access to this business at once, and any session they have here ends.</p>
    </ConfirmButton>
  );
}

export function RevokeInvite({ id, email }: { id: string; email: string }) {
  return (
    <ConfirmButton
      small
      label="Withdraw"
      title="Withdraw this invite?"
      confirmLabel="Withdraw invite"
      action={revokeInviteAction}
      hidden={{ id }}
    >
      <p>The link sent to {email} stops working.</p>
    </ConfirmButton>
  );
}
