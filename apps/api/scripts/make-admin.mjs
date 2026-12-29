// Gives (or takes away) platform-admin rights.
//   pnpm --filter @upi/api make-admin you@example.com
//   pnpm --filter @upi/api make-admin you@example.com --remove
//
// Uses DATABASE_URL from the environment (loaded from apps/api/.env locally via --env-file-if-exists).
// An admin must also turn on two-factor authentication in the dashboard (Account page) before /admin opens.
import { PrismaClient } from '@prisma/client';

const [, , emailArg, flag] = process.argv;
const email = emailArg?.trim().toLowerCase();
if (!email || email.startsWith('-') || (flag && flag !== '--remove')) {
  console.error('Usage: make-admin <email> [--remove]');
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  const isAdmin = flag !== '--remove';
  const { count } = await prisma.user.updateMany({ where: { email }, data: { isAdmin } });
  if (count === 0) {
    console.error(`No user with the email ${email}. They need to sign up first.`);
    process.exit(1);
  }
  process.stdout.write(
    (isAdmin
      ? `${email} is now a platform admin. They must turn on two-factor authentication (Account page) to use /admin.`
      : `${email} is no longer a platform admin.`) + '\n',
  );
} finally {
  await prisma.$disconnect();
}
