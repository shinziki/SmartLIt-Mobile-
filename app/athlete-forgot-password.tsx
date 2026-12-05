import EmailCodePasswordReset from '@/components/auth/EmailCodePasswordReset';

// Forgot password: a code is emailed to the athlete's address to confirm the reset
export default function AthleteForgotPasswordScreen() {
  return <EmailCodePasswordReset role="athlete" />;
}
