import EmailCodePasswordReset from '@/components/auth/EmailCodePasswordReset';

// Forgot password: a code is emailed to the coach's address to confirm the reset
export default function CoachForgotPasswordScreen() {
  return <EmailCodePasswordReset role="coach" />;
}
