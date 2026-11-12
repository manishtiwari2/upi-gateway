'use client';

import { useActionState, useEffect } from 'react';
import { Button } from '../../../../components/Button';
import { Field, SelectField, TextareaField } from '../../../../components/Field';
import { FormMessage } from '../../../../components/FormMessage';
import { useToast } from '../../../../components/Toast';
import page from '../page.module.css';
import { saveSettingsAction } from './actions';

interface Props {
  name: string;
  rotationMode: string;
  domains: string[];
  canEditName: boolean;
}

export function SettingsForm({ name, rotationMode, domains, canEditName }: Props) {
  const [state, action, pending] = useActionState(saveSettingsAction, {});
  const toast = useToast();
  useEffect(() => {
    if (state.notice) toast.success(state.notice);
  }, [state, toast]);
  const errors = state.fieldErrors ?? {};

  return (
    <form action={action} className={page.stacked} noValidate style={{ maxWidth: 560 }}>
      {state.error ? <FormMessage state={{ error: state.error }} /> : null}
      {canEditName ? (
        <Field
          label="Business name"
          name="name"
          required
          defaultValue={state.values?.name ?? name}
          error={errors.name}
        />
      ) : (
        <Field label="Business name" value={name} disabled readOnly hint="Only an owner can change this." />
      )}
      <SelectField
        label="Which payment account gets new orders"
        name="rotation_mode"
        defaultValue={rotationMode}
        hint="Random spreads orders across your active accounts. Default first always uses the default account."
        error={errors.rotation_mode}
      >
        <option value="random">Random across active accounts</option>
        <option value="default_first">Default account first</option>
      </SelectField>
      <TextareaField
        label="Allowed redirect domains"
        name="allowed_redirect_domains"
        defaultValue={state.values?.allowed_redirect_domains ?? domains.join('\n')}
        hint="One domain per line, like shop.example.com. A customer is only sent back to a redirect URL on one of these."
        error={errors.allowed_redirect_domains}
      />
      <div>
        <Button type="submit" loading={pending}>
          Save settings
        </Button>
      </div>
    </form>
  );
}
