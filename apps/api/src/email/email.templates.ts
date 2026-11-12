import type { OutgoingEmail } from './email.service';

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

function build(
  to: string,
  subject: string,
  name: string,
  lines: string[],
  link: string,
  footer: string,
): OutgoingEmail {
  const text = [`Hi ${name},`, '', ...lines, '', link, '', footer].join('\n');
  const html =
    `<p>Hi ${escapeHtml(name)},</p>` +
    lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('') +
    `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>` +
    `<p style="color:#666">${escapeHtml(footer)}</p>`;
  return { to, subject, text, html };
}

export function verificationEmail(to: string, name: string, link: string): OutgoingEmail {
  return build(
    to,
    'Verify your email address',
    name,
    [
      'Please confirm your email address to finish setting up your account.',
      'This link works once and expires in 24 hours.',
    ],
    link,
    'If you did not create an account, you can ignore this email.',
  );
}

export function passwordResetEmail(to: string, name: string, link: string): OutgoingEmail {
  return build(
    to,
    'Reset your password',
    name,
    ['We received a request to reset your password.', 'This link works once and expires in 30 minutes.'],
    link,
    'If you did not ask for this, you can ignore this email. Your password will not change.',
  );
}

export function inviteEmail(
  to: string,
  inviterName: string,
  merchantName: string,
  role: string,
  link: string,
): OutgoingEmail {
  return build(
    to,
    `${inviterName} invited you to ${merchantName}`,
    to,
    [`${inviterName} invited you to join ${merchantName} as ${role}.`, 'This link works once and expires in 7 days.'],
    link,
    'If you were not expecting this, you can ignore this email.',
  );
}
