import PasswordRequirements from '@/components/PasswordRequirements';
import { consentStatements, PrivacyNoticeSections } from '@/components/PrivacyConsentScreen';
import { getPasswordError } from '@/lib/passwordValidation';
import { hasPrivacySchema, PRIVACY_SCHEMA_MISSING_MESSAGE } from '@/lib/accountLookup';
import {
    EMAIL_VERIFICATION_OFF_MESSAGE,
    emailVerificationEnabled,
    friendlyAuthError,
    isExistingAccount,
    setPendingSignup,
} from '@/lib/signupVerification';
import { supabase } from '@/lib/supabase';
import {
    formatJoinCode,
    isCompleteJoinCode,
    teamForCode,
    teamProblemMessage,
    type Team,
} from '@/lib/teams';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import {
    KeyboardAvoidingView,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    View,
} from 'react-native';
import {
    Avatar,
    IconButton,
    Button,
    Checkbox,
    HelperText,
    Menu,
    Modal,
    Portal,
    Snackbar,
    Text,
    TextInput,
    useTheme
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

const GENDER_OPTIONS = [
    { label: 'Male', icon: 'gender-male' },
    { label: 'Female', icon: 'gender-female' },
    { label: 'Other', icon: 'gender-non-binary' },
    { label: 'Prefer not to say', icon: 'account-question-outline' },
];

// Shown on the form only (not saved to the account); it picks the email hint, and a
// school with a `domain` requires an email at that domain
const INSTITUTION_OPTIONS: { label: string; icon: string; emailHint: string; domain?: string }[] = [
    { label: 'Eastern Visayas State University (EVSU)', icon: 'school-outline', emailHint: 'e.g. juan@evsu.edu.ph', domain: 'evsu.edu.ph' },
    { label: 'Western Leyte College (WLC)', icon: 'school-outline', emailHint: 'e.g. juan@wlcormoc.edu.ph', domain: 'wlcormoc.edu.ph' },
    { label: 'AMA Computer Learning Center (ACLC)', icon: 'school-outline', emailHint: 'e.g. your school or personal email' },
    { label: 'Other', icon: 'domain', emailHint: 'e.g. juan@gmail.com' },
];

export default function AthleteRegisterScreen() {
    const theme = useTheme();
    const router = useRouter();
    const [firstName, setFirstName] = useState('');
    const [lastName, setLastName] = useState('');
    const [middleName, setMiddleName] = useState('');
    const [gender, setGender] = useState('');
    const [genderMenuVisible, setGenderMenuVisible] = useState(false);
    const [birthDate, setBirthDate] = useState<Date | null>(null);
    const [showDatePicker, setShowDatePicker] = useState(false);
    const [institution, setInstitution] = useState('');
    const [institutionMenuVisible, setInstitutionMenuVisible] = useState(false);
    const [email, setEmail] = useState('');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [secureTextEntry, setSecureTextEntry] = useState(true);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [snackbarVisible, setSnackbarVisible] = useState(false);
    // Team code from the coach: checked as soon as all 6 characters are in
    const [teamCode, setTeamCode] = useState('');
    const [codeTeam, setCodeTeam] = useState<Team | null>(null);
    const [codeMessage, setCodeMessage] = useState('');
    const [checkingCode, setCheckingCode] = useState(false);
    const latestCode = useRef('');

    const handleTeamCodeChange = async (value: string) => {
        const formatted = formatJoinCode(value);
        latestCode.current = formatted;
        setTeamCode(formatted);
        setCodeTeam(null);
        setCodeMessage('');
        if (!isCompleteJoinCode(formatted)) return;
        setCheckingCode(true);
        const { team, problem } = await teamForCode(formatted);
        setCheckingCode(false);
        // Ignore a slow answer for a code that has since been edited
        if (latestCode.current !== formatted) return;
        setCodeTeam(team);
        setCodeMessage(problem ? teamProblemMessage(problem) : '');
    };

    const handleDateChange = (event: DateTimePickerEvent, selectedDate?: Date) => {
        if (Platform.OS === 'android') {
            setShowDatePicker(false);
            if (event.type === 'set' && selectedDate) {
                setBirthDate(selectedDate);
            }
        } else if (selectedDate) {
            setBirthDate(selectedDate);
        }
    };

    const formattedBirthDate = birthDate
        ? birthDate.toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
        })
        : '';

    // Privacy & data consent (RA 10173): a new athlete agrees before the account is made,
    // as coaches do (coach-register.tsx); first sign-in then doesn't ask again
    const consentText = consentStatements('athlete');
    const [noticeVisible, setNoticeVisible] = useState(false);
    const [agreeConsent, setAgreeConsent] = useState(false);
    const [agreeAdult, setAgreeAdult] = useState(false);

    const handleRegister = async () => {
        if (!agreeConsent || !agreeAdult) {
            setError('Please read the privacy notice and tick both boxes to continue.');
            setSnackbarVisible(true);
            return;
        }
        const cleanEmail = email.trim().toLowerCase();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!institution) {
            setError('Please select your school or institution.');
            setSnackbarVisible(true);
            return;
        }

        if (!cleanEmail || !emailRegex.test(cleanEmail)) {
            setError('Please enter a valid email address.');
            setSnackbarVisible(true);
            return;
        }

        const schoolDomain = INSTITUTION_OPTIONS.find((o) => o.label === institution)?.domain;
        if (schoolDomain && !cleanEmail.endsWith(`@${schoolDomain}`)) {
            setError(`Please use your school email (@${schoolDomain}).`);
            setSnackbarVisible(true);
            return;
        }

        // Validate required fields
        if (!firstName.trim() || !lastName.trim() || !username.trim() || !password.trim()) {
            setError('Please fill in all required fields.');
            setSnackbarVisible(true);
            return;
        }

        if (!isCompleteJoinCode(teamCode)) {
            setError('Enter the 6-character team code from your coach.');
            setSnackbarVisible(true);
            return;
        }

        if (!gender) {
            setError('Please select a gender.');
            setSnackbarVisible(true);
            return;
        }

        if (!birthDate) {
            setError('Please select your birthdate.');
            setSnackbarVisible(true);
            return;
        }

        if (password !== confirmPassword) {
            setError('Passwords do not match.');
            setSnackbarVisible(true);
            return;
        }

        const passwordError = getPasswordError(password);
        if (passwordError) {
            setError(passwordError);
            setSnackbarVisible(true);
            return;
        }

        setLoading(true);
        setError('');

        try {
            // The team code must be valid before an account is created for it
            const codeCheck = await teamForCode(teamCode);
            if (!codeCheck.team) {
                setError(teamProblemMessage(codeCheck.problem ?? 'invalid_code'));
                setSnackbarVisible(true);
                setLoading(false);
                return;
            }

            // Format birthdate as YYYY-MM-DD for storage
            const birthdateStr = birthDate.toISOString().split('T')[0];

            // The profile row needs the privacy columns; check before creating the Auth
            // account so a failed save doesn't leave an account that blocks re-registering
            if (!(await hasPrivacySchema('tbl_athletes'))) {
                setError(PRIVACY_SCHEMA_MISSING_MESSAGE);
                setSnackbarVisible(true);
                setLoading(false);
                return;
            }

            // The account must only become usable after the emailed code: don't create one
            // while Supabase is set to confirm emails on its own ("Confirm email" off)
            if ((await emailVerificationEnabled()) === false) {
                setError(EMAIL_VERIFICATION_OFF_MESSAGE);
                setSnackbarVisible(true);
                setLoading(false);
                return;
            }

            // Sign up with Supabase Auth
            const { data: authData, error: signUpError } = await supabase.auth.signUp({
                email: email.trim(),
                password: password,
                options: {
                    data: {
                        firstName: firstName.trim(),
                        middleName: middleName.trim(),
                        lastName: lastName.trim(),
                        username: username.trim(),
                        birthdate: birthdateStr,
                        gender: gender,
                        role: 'Athlete',
                    },
                },
            });

            if (signUpError) {
                setError(friendlyAuthError(signUpError.message));
                setSnackbarVisible(true);
                setLoading(false);
                return;
            }

            // With "Confirm email" on, Supabase answers an already-confirmed email with a
            // user that has no identities (and sends nothing)
            if (isExistingAccount(authData.user)) {
                setError('An account with this email already exists. Please sign in instead.');
                setSnackbarVisible(true);
                setLoading(false);
                return;
            }

            // The profile row, consent and team join are saved once the account is signed in.
            // Email confirmation on (the normal case): Supabase emailed a 6-digit code and gave
            // no session, so they're saved on the Verify your email screen after the code.
            const signup = {
                role: 'athlete' as const,
                email: cleanEmail,
                password,
                profile: {
                    firstName: firstName.trim(),
                    middleName: middleName.trim(),
                    lastName: lastName.trim(),
                    username: username.trim(),
                    birthdate: birthdateStr,
                    gender,
                },
                teamCode,
                consentGiven: true,
            };
            if (!authData.session) {
                setPendingSignup({ ...signup, from: 'register' });
                router.push('/verify-email');
                return;
            }

            // Supabase signed the account in without a code ("Confirm email" off): nothing is
            // saved, so the account stays unusable until it is verified with a code
            await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
            setError(EMAIL_VERIFICATION_OFF_MESSAGE);
            setSnackbarVisible(true);
        } catch (err: any) {
            setError(err.message || 'An unexpected error occurred.');
            setSnackbarVisible(true);
        } finally {
            setLoading(false);
        }
    };

    return (
        <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={styles.keyboardAvoid}
            >
                <ScrollView
                    contentContainerStyle={styles.scrollContent}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                >
                    {/* ─── Branding Section ─── */}
                    {router.canGoBack() && (
                      <IconButton icon="arrow-left" onPress={() => router.back()} accessibilityLabel="Back" style={{ marginLeft: -12, marginBottom: 8 }} />
                    )}
                    <View style={[styles.brandingSection, { alignItems: 'flex-start', marginBottom: 24 }]}>
                      <Avatar.Icon
                        size={64}
                        icon="account-plus-outline"
                        style={{ backgroundColor: theme.colors.primaryContainer }}
                        color={theme.colors.onPrimaryContainer}
                      />
                    </View>

                    {/* ─── Form Section ─── */}
                    <View style={styles.formSection}>
                        <Text
                            variant="headlineSmall"
                            style={[styles.formTitle, { color: theme.colors.onBackground }]}
                        >
                            Create your account
                        </Text>
                        <Text
                            variant="bodyMedium"
                            style={[styles.formSubtitle, { color: theme.colors.onSurfaceVariant }]}
                        >
                            You’ll use these to sign in as an athlete
                        </Text>

                        {/* Team code (from the coach) */}
                        <TextInput
                            mode="outlined"
                            label="Team code"
                            placeholder="ABC-123"
                            value={teamCode}
                            onChangeText={handleTeamCodeChange}
                            autoCapitalize="characters"
                            autoCorrect={false}
                            maxLength={7}
                            left={<TextInput.Icon icon="account-group-outline" />}
                            right={checkingCode ? <TextInput.Icon icon="timer-sand" /> : codeTeam ? <TextInput.Icon icon="check-circle" color={theme.colors.primary} /> : undefined}
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            error={!!codeMessage}
                            disabled={loading}
                        />
                        <HelperText
                            type={codeMessage ? 'error' : 'info'}
                            visible
                            style={styles.teamHelper}
                        >
                            {codeMessage
                                ? codeMessage
                                : codeTeam
                                    ? `Team: ${codeTeam.name}`
                                    : 'Ask your coach for your team code.'}
                        </HelperText>

                        {/* First Name Input */}
                        <TextInput
                            mode="outlined"
                            label="First Name"
                            value={firstName}
                            onChangeText={setFirstName}
                            keyboardType="default"
                            autoCapitalize="words"
                            left={<TextInput.Icon icon="account" />}
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            disabled={loading}
                        />

                        {/* Middle Name Input */}
                        <TextInput
                            mode="outlined"
                            label="Middle Name"
                            value={middleName}
                            onChangeText={setMiddleName}
                            keyboardType="default"
                            autoCapitalize="words"
                            left={<TextInput.Icon icon="account" />}
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            disabled={loading}
                        />

                        {/* Last Name Input */}
                        <TextInput
                            mode="outlined"
                            label="Last Name"
                            value={lastName}
                            onChangeText={setLastName}
                            keyboardType="default"
                            autoCapitalize="words"
                            left={<TextInput.Icon icon="account" />}
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            disabled={loading}
                        />

                        {/* Username Input */}
                        <TextInput
                            mode="outlined"
                            label="Username"
                            value={username}
                            onChangeText={setUsername}
                            keyboardType="default"
                            autoCapitalize="none"
                            autoComplete="username"
                            left={<TextInput.Icon icon="file-account" />}
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            disabled={loading}
                        />

                        {/* Birthdate Date Selection */}
                        <Pressable onPress={() => !loading && setShowDatePicker(true)}>
                            <TextInput
                                mode="outlined"
                                label="Birthdate"
                                value={formattedBirthDate}
                                editable={false}
                                pointerEvents="none"
                                left={<TextInput.Icon icon="calendar-outline" />}
                                right={<TextInput.Icon icon="calendar" />}
                                style={styles.input}
                                outlineStyle={styles.inputOutline}
                                disabled={loading}
                            />
                        </Pressable>

                        {/* Android Date Picker */}
                        {Platform.OS === 'android' && showDatePicker && (
                            <DateTimePicker
                                value={birthDate || new Date(2000, 0, 1)}
                                mode="date"
                                // Month / day / year wheels: a birth year is a few flicks away instead of
                                // paging back through the calendar month by month
                                display="spinner"
                                maximumDate={new Date()}
                                minimumDate={new Date(1920, 0, 1)}
                                onChange={handleDateChange}
                            />
                        )}

                        {/* iOS Date Picker Modal */}
                        {Platform.OS === 'ios' && (
                            <Portal>
                                <Modal
                                    visible={showDatePicker}
                                    onDismiss={() => setShowDatePicker(false)}
                                    contentContainerStyle={[
                                        styles.dateModalContainer,
                                        { backgroundColor: theme.colors.elevation.level3 },
                                    ]}
                                >
                                    <Text
                                        variant="titleMedium"
                                        style={[styles.dateModalTitle, { color: theme.colors.onSurface }]}
                                    >
                                        Select Birthdate
                                    </Text>
                                    <DateTimePicker
                                        value={birthDate || new Date(2000, 0, 1)}
                                        mode="date"
                                        display="spinner"
                                        maximumDate={new Date()}
                                        minimumDate={new Date(1920, 0, 1)}
                                        onChange={handleDateChange}
                                        textColor={theme.colors.onSurface}
                                    />
                                    <Button
                                        mode="contained"
                                        onPress={() => {
                                            if (!birthDate) setBirthDate(new Date(2000, 0, 1));
                                            setShowDatePicker(false);
                                        }}
                                        style={styles.dateModalDoneButton}
                                    >
                                        Done
                                    </Button>
                                </Modal>
                            </Portal>
                        )}

                        {/* Gender Dropdown Selection */}
                        <Menu
                            visible={genderMenuVisible}
                            onDismiss={() => setGenderMenuVisible(false)}
                            anchor={
                                <Pressable onPress={() => !loading && setGenderMenuVisible(true)}>
                                    <TextInput
                                        mode="outlined"
                                        label="Gender"
                                        value={gender}
                                        editable={false}
                                        pointerEvents="none"
                                        left={<TextInput.Icon icon="account-supervisor-outline" />}
                                        right={
                                            <TextInput.Icon
                                                icon={genderMenuVisible ? 'chevron-up' : 'chevron-down'}
                                            />
                                        }
                                        style={styles.input}
                                        outlineStyle={styles.inputOutline}
                                        disabled={loading}
                                    />
                                </Pressable>
                            }
                            contentStyle={[
                                styles.menuContent,
                                { backgroundColor: theme.colors.elevation.level3 },
                            ]}
                        >
                            {GENDER_OPTIONS.map((item) => (
                                <Menu.Item
                                    key={item.label}
                                    onPress={() => {
                                        setGender(item.label);
                                        setGenderMenuVisible(false);
                                    }}
                                    title={item.label}
                                    leadingIcon={item.icon}
                                    trailingIcon={gender === item.label ? 'check' : undefined}
                                />
                            ))}
                        </Menu>

                        {/* School / Institution Dropdown */}
                        <Menu
                            visible={institutionMenuVisible}
                            onDismiss={() => setInstitutionMenuVisible(false)}
                            anchor={
                                <Pressable onPress={() => !loading && setInstitutionMenuVisible(true)}>
                                    <TextInput
                                        mode="outlined"
                                        label="School / Institution"
                                        value={institution}
                                        editable={false}
                                        pointerEvents="none"
                                        left={<TextInput.Icon icon="school-outline" />}
                                        right={
                                            <TextInput.Icon
                                                icon={institutionMenuVisible ? 'chevron-up' : 'chevron-down'}
                                            />
                                        }
                                        style={styles.input}
                                        outlineStyle={styles.inputOutline}
                                        disabled={loading}
                                    />
                                </Pressable>
                            }
                            contentStyle={[
                                styles.menuContent,
                                { backgroundColor: theme.colors.elevation.level3 },
                            ]}
                        >
                            {INSTITUTION_OPTIONS.map((item) => (
                                <Menu.Item
                                    key={item.label}
                                    onPress={() => {
                                        setInstitution(item.label);
                                        setInstitutionMenuVisible(false);
                                    }}
                                    title={item.label}
                                    leadingIcon={item.icon}
                                    trailingIcon={institution === item.label ? 'check' : undefined}
                                />
                            ))}
                        </Menu>

                        {/* Email Input */}
                        <TextInput
                            mode="outlined"
                            label="Email"
                            placeholder={
                                INSTITUTION_OPTIONS.find((o) => o.label === institution)?.emailHint ??
                                'e.g. juan@gmail.com'
                            }
                            value={email}
                            onChangeText={setEmail}
                            keyboardType="email-address"
                            autoCapitalize="none"
                            autoComplete="email"
                            left={<TextInput.Icon icon="email-outline" />}
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            disabled={loading}
                        />

                        {/* Password Input */}
                        <TextInput
                            mode="outlined"
                            label="Password"
                            value={password}
                            onChangeText={setPassword}
                            secureTextEntry={secureTextEntry}
                            autoCapitalize="none"
                            autoComplete="password"
                            left={<TextInput.Icon icon="lock-outline" />}
                            right={
                                <TextInput.Icon
                                    icon={secureTextEntry ? 'eye-off-outline' : 'eye-outline'}
                                    onPress={() => setSecureTextEntry(!secureTextEntry)}
                                />
                            }
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            disabled={loading}
                        />

                        <PasswordRequirements password={password} />

                        {/* Confirm Password Input */}
                        <TextInput
                            mode="outlined"
                            label="Confirm Password"
                            value={confirmPassword}
                            onChangeText={setConfirmPassword}
                            secureTextEntry={secureTextEntry}
                            autoCapitalize="none"
                            autoComplete="password"
                            left={<TextInput.Icon icon="lock-outline" />}
                            right={
                                <TextInput.Icon
                                    icon={secureTextEntry ? 'eye-off-outline' : 'eye-outline'}
                                    onPress={() => setSecureTextEntry(!secureTextEntry)}
                                />
                            }
                            style={styles.input}
                            outlineStyle={styles.inputOutline}
                            disabled={loading}
                        />

                        {/* Privacy & data consent */}
                        <View style={[styles.consentBox, { borderColor: theme.colors.outlineVariant }]}>
                            <Text variant="titleSmall" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
                                Privacy & data consent
                            </Text>
                            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4 }}>
                                SmartLit records your training data and location during sessions. Please read how it
                                is handled (RA 10173, Data Privacy Act).
                            </Text>
                            <Button
                                mode="outlined"
                                icon="shield-lock-outline"
                                onPress={() => setNoticeVisible(true)}
                                style={{ marginTop: 10, borderRadius: 12 }}
                                disabled={loading}
                            >
                                Read the privacy notice
                            </Button>
                            <Pressable style={styles.consentRow} onPress={() => setAgreeConsent((v) => !v)} disabled={loading}>
                                <Checkbox.Android
                                    status={agreeConsent ? 'checked' : 'unchecked'}
                                    onPress={() => setAgreeConsent((v) => !v)}
                                    disabled={loading}
                                />
                                <Text variant="bodySmall" style={[styles.consentText, { color: theme.colors.onSurface }]}>
                                    {consentText.agree}
                                </Text>
                            </Pressable>
                            <Pressable style={styles.consentRow} onPress={() => setAgreeAdult((v) => !v)} disabled={loading}>
                                <Checkbox.Android
                                    status={agreeAdult ? 'checked' : 'unchecked'}
                                    onPress={() => setAgreeAdult((v) => !v)}
                                    disabled={loading}
                                />
                                <Text variant="bodySmall" style={[styles.consentText, { color: theme.colors.onSurface }]}>
                                    {consentText.second}
                                </Text>
                            </Pressable>
                        </View>

                        <Portal>
                            <Modal
                                visible={noticeVisible}
                                onDismiss={() => setNoticeVisible(false)}
                                contentContainerStyle={[styles.noticeModal, { backgroundColor: theme.colors.background }]}
                            >
                                <Text variant="titleLarge" style={{ fontWeight: '800', color: theme.colors.onSurface, marginBottom: 8 }}>
                                    Your privacy
                                </Text>
                                <ScrollView style={{ flexGrow: 0 }}>
                                    <PrivacyNoticeSections role="athlete" />
                                </ScrollView>
                                <Button
                                    mode="contained"
                                    onPress={() => {
                                        // The 18+ / guardian statement stays a separate, explicit tick
                                        setNoticeVisible(false);
                                        setAgreeConsent(true);
                                    }}
                                    style={{ marginTop: 12, borderRadius: 12 }}
                                >
                                    I have read this and agree
                                </Button>
                                <Button mode="text" onPress={() => setNoticeVisible(false)}>
                                    Close
                                </Button>
                            </Modal>
                        </Portal>

                        {/* Create Account Button */}
                        <Button
                            mode="contained"
                            onPress={handleRegister}
                            style={styles.signInButton}
                            contentStyle={styles.signInButtonContent}
                            labelStyle={styles.signInButtonLabel}
                            loading={loading}
                            disabled={loading || !agreeConsent || !agreeAdult}
                        >
                            Create Account
                        </Button>

                        {/* Back to Sign In Button */}
                        <Button
                            mode="contained-tonal"
                            onPress={() => { router.push('/athlete-sign-in') }}
                            style={styles.signInButton}
                            contentStyle={styles.signInButtonContent}
                            labelStyle={styles.signInButtonLabel}
                            disabled={loading}
                        >
                            Back to Sign In
                        </Button>
                    </View>

                    {/* ─── Footer ─── */}
                    <View style={styles.footer}>
                        <Text
                            variant="bodySmall"
                            style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}
                        >
                            By signing in you agree to our{' '}
                            <Text
                                variant="bodySmall"
                                style={{ color: theme.colors.primary, textDecorationLine: 'underline' }}
                                onPress={() => { }}
                            >
                                Terms of Use
                            </Text>
                            . Data is{'\n'}protected under RA 10173.
                        </Text>
                    </View>
                </ScrollView>
            </KeyboardAvoidingView>

            {/* ─── Error Snackbar ─── */}
            <Snackbar
                visible={snackbarVisible}
                onDismiss={() => setSnackbarVisible(false)}
                duration={4000}
                action={{ label: 'OK', onPress: () => setSnackbarVisible(false) }}
                style={{ backgroundColor: theme.colors.errorContainer }}
            >
                <Text style={{ color: theme.colors.onErrorContainer }}>{error}</Text>
            </Snackbar>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safeArea: {
        flex: 1,
    },
    keyboardAvoid: {
        flex: 1,
    },
    scrollContent: {
        flexGrow: 1,
        paddingHorizontal: 24,
        paddingTop: 32,
        paddingBottom: 24,
    },

    // ─── Branding ───
    brandingSection: {
        alignItems: 'center',
        marginBottom: 32,
    },
    appTitle: {
        fontWeight: '700',
        marginTop: 12,
        marginBottom: 4,
    },

    // ─── Form ───
    formSection: {
        flex: 1,
    },
    formTitle: {
        fontWeight: '400',
        marginBottom: 4,
    },
    formSubtitle: {
        marginBottom: 20,
    },
    input: {
        marginBottom: 12,
        backgroundColor: 'transparent',
    },
    inputOutline: {
        borderRadius: 12,
    },

    // ─── Sign In Button ───
    teamHelper: {
        marginTop: -8,
        marginBottom: 4,
    },
    signInButton: {
        borderRadius: 24,
        marginBottom: 20,
    },
    signInButtonContent: {
        paddingVertical: 6,
    },
    signInButtonLabel: {
        fontSize: 16,
        fontWeight: '600',
        letterSpacing: 0.5,
    },

    // ─── Privacy consent ───
    consentBox: {
        borderWidth: 1,
        borderRadius: 14,
        padding: 12,
        marginTop: 8,
        marginBottom: 16,
    },
    consentRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 6,
        paddingRight: 8,
    },
    consentText: {
        flex: 1,
    },
    noticeModal: {
        margin: 16,
        padding: 16,
        borderRadius: 18,
        maxHeight: '85%',
    },

    // ─── Modal & Menu ───
    dateModalContainer: {
        marginHorizontal: 24,
        padding: 20,
        borderRadius: 16,
        alignItems: 'center',
    },
    dateModalTitle: {
        marginBottom: 16,
        fontWeight: '600',
    },
    dateModalDoneButton: {
        marginTop: 16,
        borderRadius: 12,
        alignSelf: 'stretch',
    },
    menuContent: {
        borderRadius: 12,
    },

    // ─── Footer ───
    footer: {
        alignItems: 'center',
        paddingTop: 8,
    },
    footerText: {
        textAlign: 'center',
        lineHeight: 18,
    },
});
