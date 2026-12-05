import DateTimePicker, {
  DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  ActivityIndicator,
  Button,
  Divider,
  Icon,
  IconButton,
  SegmentedButtons,
  Text,
  TextInput,
  useTheme,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import DrillsEditor, { DrillItem } from '../../components/DrillsEditor';
import { normalizeCategory } from '@/constants/regimes';
import { getActiveTeamId, listMyTeams } from '@/lib/coachTeams';
import { drillHasSetsReps } from '@/lib/drillTargets';
import VenueMapPicker, { VenueCoords } from '../../components/VenueMapPicker';
import { geocodePlace } from '../../lib/geocode';
import {
  createSession,
  getCurrentCoachRecord,
  getUpcomingSessions,
  LocationType,
  updateSession,
  parseClockTime,
} from '../../lib/sessionService';

const LOCATION_TYPE_BUTTONS = [
  { value: 'venue' as LocationType, label: 'Venue', icon: 'map-marker' },
  { value: 'at_home' as LocationType, label: 'At Home', icon: 'home' },
];

// ─── Helpers ──────────────────────────────────────────────────

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/** Parses a stored "YYYY-MM-DD" date as a local date. */
function parseDbDate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : new Date();
}

/** Parses a stored "4:00 PM" time onto `day`; null for "TBD" or unreadable values. */
function parseDbTime(value: string | null | undefined, day: Date): Date | null {
  // Also reads times saved as "4:00?PM" (see parseClockTime)
  const t = parseClockTime(value);
  if (!t) return null;
  const result = new Date(day);
  result.setHours(t.hours, t.minutes, 0, 0);
  return result;
}

// ─── Main Screen ──────────────────────────────────────────────

export default function AddSessionScreen() {
  const theme = useTheme();
  const router = useRouter();
  // When an id is passed, this screen edits that session instead of creating one
  const { id: editId } = useLocalSearchParams<{ id?: string }>();
  const isEditing = !!editId;
  const [loadingSession, setLoadingSession] = useState(isEditing);

  // Form state
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(new Date());
  const [startTime, setStartTime] = useState<Date | null>(null);
  const [endTime, setEndTime] = useState<Date | null>(null);
  const [locationType, setLocationType] = useState<LocationType>('venue');
  const [venueName, setVenueName] = useState('');
  const [venueCoords, setVenueCoords] = useState<VenueCoords | null>(null);
  const [geofenceRadius, setGeofenceRadius] = useState('40');
  const [drills, setDrills] = useState<DrillItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [searchingVenue, setSearchingVenue] = useState(false);
  // Venue name that was filled in automatically (from the GPS button) - don't re-geocode it
  const autoFilledNameRef = useRef<string | null>(null);

  // Who is creating the session: looked up while the form is filled in, so Save only
  // has to send the session itself
  const coachRecordRef = useRef<ReturnType<typeof getCurrentCoachRecord> | null>(null);
  useEffect(() => {
    coachRecordRef.current = getCurrentCoachRecord();
  }, []);

  // When the coach types a venue name, move the map pin to that place
  useEffect(() => {
    const name = venueName.trim();
    if (locationType !== 'venue' || name.length < 3 || name === autoFilledNameRef.current) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearchingVenue(true);
      const point = await geocodePlace(name);
      if (!cancelled) {
        setSearchingVenue(false);
        if (point) setVenueCoords(point);
      }
    }, 800);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      setSearchingVenue(false);
    };
  }, [venueName, locationType]);

  // Edit mode: fill the form with the session being edited
  useEffect(() => {
    if (!editId) return;
    let cancelled = false;
    (async () => {
      try {
        const sessions = await getUpcomingSessions();
        const session = sessions.find((s) => String(s.id) === String(editId));
        if (cancelled) return;
        if (!session) {
          Alert.alert('Session Not Found', 'This session may have been deleted.', [
            { text: 'OK', onPress: () => router.back() },
          ]);
          return;
        }
        const day = parseDbDate(session.date);
        setTitle(session.title);
        setDate(day);
        setStartTime(parseDbTime(session.startTime, day));
        setEndTime(parseDbTime(session.endTime, day));
        setLocationType(session.locationType);
        if (session.locationType === 'venue') {
          // Keep the saved pin: don't let the name lookup move it
          autoFilledNameRef.current = session.venueName || '';
          setVenueName(session.venueName || '');
          if (session.latitude != null && session.longitude != null) {
            setVenueCoords({ latitude: session.latitude, longitude: session.longitude });
          }
          setGeofenceRadius(String(session.geofenceRadius ?? 40));
        }
        setDrills(
          (session.drills || []).map((d) => ({
            id: d.id,
            name: d.name,
            durationMinutes: d.durationMinutes,
            category: normalizeCategory(d.category),
            // Warm-up and Running no longer have sets × reps
            ...(drillHasSetsReps(normalizeCategory(d.category))
              ? { sets: d.sets, reps: d.reps, restSeconds: d.restSeconds }
              : {}),
            restAfterSeconds: d.restAfterSeconds,
            // Drills from a drill type that no longer exists can't be picked again
            workouts:
              normalizeCategory(d.category) === d.category
                ? (d as { workouts?: string[] }).workouts
                : [],
          }))
        );
      } catch (err) {
        console.error('Failed to load session for editing:', err);
      } finally {
        if (!cancelled) setLoadingSession(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [editId, router]);

  const handlePlaceNameResolved = (name: string) => {
    autoFilledNameRef.current = name;
    setVenueName(name);
  };

  // Picker visibility
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showStartTimePicker, setShowStartTimePicker] = useState(false);
  const [showEndTimePicker, setShowEndTimePicker] = useState(false);

  // The session ends when its workouts do: start time + the total of the drill durations
  // (the "N min total" shown in the drills editor). Picked by hand only when there are no drills.
  const totalDurationMinutes = useMemo(
    () => drills.reduce((sum, d) => sum + (Number(d.durationMinutes) || 0), 0),
    [drills]
  );
  const endIsAuto = totalDurationMinutes > 0;
  const shownEndTime = endIsAuto
    ? startTime
      ? new Date(startTime.getTime() + totalDurationMinutes * 60_000)
      : null
    : endTime;

  // ─── Date / Time Handlers ───

  const onDateChange = (_event: DateTimePickerEvent, selectedDate?: Date) => {
    setShowDatePicker(false);
    if (selectedDate) setDate(selectedDate);
  };

  const onStartTimeChange = (_event: DateTimePickerEvent, selected?: Date) => {
    setShowStartTimePicker(false);
    if (selected) setStartTime(selected);
  };

  const onEndTimeChange = (_event: DateTimePickerEvent, selected?: Date) => {
    setShowEndTimePicker(false);
    if (selected) setEndTime(selected);
  };

  // ─── Submit Handler ───

  const handleCreate = async () => {
    if (!title.trim()) {
      Alert.alert('Missing Title', 'Please enter a title for the session.');
      return;
    }

    if (locationType === 'venue' && !venueName.trim()) {
      Alert.alert('Missing Venue', 'Please enter a venue name for this session.');
      return;
    }

    // Times are stored without a date, so the session has to end on the day it starts
    if (startTime && shownEndTime && shownEndTime.getDate() !== startTime.getDate()) {
      Alert.alert(
        'Ends after midnight',
        `Starting at ${formatTime(startTime)}, ${totalDurationMinutes} min of workouts would run past midnight. Choose an earlier start time or shorten the drills.`
      );
      return;
    }

    setSaving(true);

    try {
      const namedDrills = drills.map((d, i) => ({
        ...d,
        name:
          d.workouts && d.workouts.length > 0
            ? d.workouts.join(', ')
            : `Drill ${i + 1}: ${d.category}`,
      }));

      const details = {
        title: title.trim(),
        date,
        startTime,
        endTime: shownEndTime,
        locationType,
        venueName: locationType === 'venue' ? venueName.trim() : null,
        latitude: locationType === 'venue' ? venueCoords?.latitude : null,
        longitude: locationType === 'venue' ? venueCoords?.longitude : null,
        geofenceRadius: locationType === 'venue' ? Number(geofenceRadius) || 40 : 40,
        drills: namedDrills,
        totalDurationMinutes,
      };

      if (isEditing) {
        await updateSession(editId, details);
        Alert.alert('Session Updated', 'Your changes have been saved.', [
          { text: 'OK', onPress: () => router.back() },
        ]);
      } else {
        // Looked up when the form opened; asked again only if that didn't work
        const coach = (await coachRecordRef.current?.catch(() => null)) ?? (await getCurrentCoachRecord());
        // A session is for one team: the one the coach is looking at
        const teamId = await getActiveTeamId();
        if (teamId == null) {
          Alert.alert('Choose a team first', 'Sessions belong to a team. Create a team, or pick one, then add the session.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Teams', onPress: () => router.push('/coach/teams' as any) },
          ]);
          return;
        }
        const teamName = (await listMyTeams().catch(() => [])).find((t) => t.id === teamId)?.name;
        const created = await createSession({ ...details, coachId: coach?.id, coachName: coach?.fullName, teamId });
        if (String(created.id).startsWith('local-')) {
          // The server couldn't be reached: athletes won't see it yet
          Alert.alert(
            'Saved on this phone only',
            "The server couldn't be reached, so athletes can't see this session yet. Check your internet connection, then create it again.",
            [{ text: 'OK', onPress: () => router.back() }]
          );
          return;
        }
        Alert.alert('Session Created', `Upcoming session has been saved${teamName ? ` for ${teamName}` : ''}!`, [
          { text: 'OK', onPress: () => router.back() },
        ]);
      }
    } catch (err: any) {
      console.error('Failed to save session:', err);
      Alert.alert('Error', err.message || 'Failed to save session. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  // Parsed radius for the map circle (with fallback)
  const parsedRadius = Math.max(10, Number(geofenceRadius) || 40);

  return (
    <SafeAreaView
      style={[styles.safeArea, { backgroundColor: theme.colors.background }]}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        {/* ─── App Bar ─── */}
        <View style={styles.appBar}>
          <IconButton
            icon="arrow-left"
            size={24}
            onPress={() => router.back()}
            iconColor={theme.colors.onSurface}
          />
          <Text
            variant="titleLarge"
            style={[styles.appBarTitle, { color: theme.colors.onSurface }]}
          >
            {isEditing ? 'Edit session' : 'Add session'}
          </Text>
          <View style={{ width: 48 }} />
        </View>

        <Divider />

        {loadingSession ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
          </View>
        ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* ═══ SESSION DETAILS ═══ */}
          <Text
            variant="titleMedium"
            style={[styles.sectionLabel, { color: theme.colors.primary }]}
          >
            Session details
          </Text>

          <TextInput
            mode="outlined"
            label="Session title"
            value={title}
            onChangeText={setTitle}
            style={styles.input}
            outlineStyle={styles.inputOutline}
          />

          {/* ═══ SCHEDULE ═══ */}
          <Text
            variant="titleMedium"
            style={[styles.sectionLabel, { color: theme.colors.primary }]}
          >
            Schedule
          </Text>

          {/* Date Picker */}
          <Pressable onPress={() => setShowDatePicker(true)}>
            <TextInput
              mode="outlined"
              label="Date"
              value={formatDate(date)}
              editable={false}
              style={styles.input}
              outlineStyle={styles.inputOutline}
              right={
                <TextInput.Icon
                  icon="calendar"
                  onPress={() => setShowDatePicker(true)}
                />
              }
            />
          </Pressable>

          {showDatePicker && (
            <DateTimePicker
              value={date}
              mode="date"
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              onChange={onDateChange}
            />
          )}

          {/* Start / End Time Row */}
          <View style={styles.timeRow}>
            <View style={styles.timeField}>
              <Pressable onPress={() => setShowStartTimePicker(true)}>
                <TextInput
                  mode="outlined"
                  label="Start time"
                  value={startTime ? formatTime(startTime) : ''}
                  editable={false}
                  style={styles.timeInput}
                  outlineStyle={styles.inputOutline}
                  right={
                    <TextInput.Icon
                      icon="clock-outline"
                      onPress={() => setShowStartTimePicker(true)}
                    />
                  }
                />
              </Pressable>
            </View>
            <View style={styles.timeField}>
              <Pressable onPress={() => !endIsAuto && setShowEndTimePicker(true)}>
                <TextInput
                  mode="outlined"
                  label="End time"
                  value={shownEndTime ? formatTime(shownEndTime) : ''}
                  editable={false}
                  style={styles.timeInput}
                  outlineStyle={styles.inputOutline}
                  right={
                    <TextInput.Icon
                      icon={endIsAuto ? 'timer-sand' : 'clock-outline'}
                      onPress={() => !endIsAuto && setShowEndTimePicker(true)}
                    />
                  }
                />
              </Pressable>
            </View>
          </View>

          {endIsAuto && (
            <Text
              variant="bodySmall"
              style={[styles.endTimeNote, { color: theme.colors.onSurfaceVariant }]}
            >
              {startTime
                ? `Ends ${totalDurationMinutes} min after the start: the total of the workouts below.`
                : `Set a start time: the end time is the start plus the ${totalDurationMinutes} min of workouts.`}
            </Text>
          )}

          {showStartTimePicker && (
            <DateTimePicker
              value={startTime ?? new Date()}
              mode="time"
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              onChange={onStartTimeChange}
            />
          )}

          {showEndTimePicker && (
            <DateTimePicker
              value={endTime ?? new Date()}
              mode="time"
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              onChange={onEndTimeChange}
            />
          )}

          {/* ═══ LOCATION ═══ */}
          <Text
            variant="titleMedium"
            style={[styles.sectionLabel, { color: theme.colors.primary }]}
          >
            Location
          </Text>

          {/* Location Type Toggle */}
          <SegmentedButtons
            value={locationType}
            onValueChange={(val) => setLocationType(val as LocationType)}
            buttons={LOCATION_TYPE_BUTTONS}
            style={styles.locationToggle}
          />

          {locationType === 'venue' ? (
            <>
              {/* Venue Name */}
              <TextInput
                mode="outlined"
                label="Venue name"
                placeholder="e.g. EVSU Ormoc Gymnasium"
                value={venueName}
                onChangeText={setVenueName}
                style={styles.input}
                outlineStyle={styles.inputOutline}
                left={<TextInput.Icon icon="map-marker" />}
                right={searchingVenue ? <TextInput.Icon icon="loading" /> : undefined}
              />

              {/* Map Picker */}
              <VenueMapPicker
                coords={venueCoords}
                onCoordsChange={setVenueCoords}
                geofenceRadius={parsedRadius}
                onPlaceNameResolved={handlePlaceNameResolved}
              />

              {/* Map hint */}
              <Text
                variant="bodySmall"
                style={[styles.mapHint, { color: theme.colors.onSurfaceVariant }]}
              >
                Tap the map to place the venue pin, or drag it to adjust
              </Text>

              {/* Geofence Radius */}
              <TextInput
                mode="outlined"
                label="Geofence radius"
                value={geofenceRadius}
                onChangeText={setGeofenceRadius}
                keyboardType="numeric"
                right={<TextInput.Affix text="m" />}
                left={<TextInput.Icon icon="radius-outline" />}
                style={styles.input}
                outlineStyle={styles.inputOutline}
              />

              {/* ─── Geofence Info Banner ─── */}
              <View
                style={[
                  styles.infoBanner,
                  { backgroundColor: theme.colors.elevation.level1 },
                ]}
              >
                <Icon source="watch" size={16} color={theme.colors.primary} />
                <Text
                  variant="bodySmall"
                  style={[styles.infoBannerText, { color: theme.colors.onSurfaceVariant }]}
                >
                  Wear OS will auto-check-in when the athlete enters the{' '}
                  {geofenceRadius}m geofence
                </Text>
              </View>
            </>
          ) : (
            /* ─── At Home Banner ─── */
            <View
              style={[
                styles.atHomeBanner,
                { backgroundColor: theme.colors.elevation.level1 },
              ]}
            >
              <Icon source="home-outline" size={20} color={theme.colors.primary} />
              <View style={styles.atHomeBannerContent}>
                <Text
                  variant="bodyMedium"
                  style={{ color: theme.colors.onSurface, fontWeight: '600' }}
                >
                  At-home session
                </Text>
                <Text
                  variant="bodySmall"
                  style={{ color: theme.colors.onSurfaceVariant }}
                >
                  No location tracking — the athlete trains at home
                </Text>
              </View>
            </View>
          )}

          {/* ═══ TRAINING REGIME (DRILLS) ═══ */}
          <Text
            variant="titleMedium"
            style={[styles.sectionLabel, { color: theme.colors.primary }]}
          >
            Drills
          </Text>

          <DrillsEditor drills={drills} onChangeDrills={setDrills} />

          {/* ─── Create Session Button ─── */}
          <Button
            mode="contained"
            onPress={handleCreate}
            style={styles.createButton}
            contentStyle={styles.createButtonContent}
            labelStyle={styles.createButtonLabel}
            loading={saving}
            disabled={saving}
          >
            {saving ? 'Saving session…' : isEditing ? 'Save changes' : 'Create session'}
          </Button>

          {/* ─── Footer Note ─── */}
          <Text
            variant="bodySmall"
            style={[styles.footerNote, { color: theme.colors.onSurfaceVariant }]}
          >
            Athletes&apos; devices will receive push notification · Check-in window ±15 min
          </Text>
        </ScrollView>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ─── App Bar ───
  appBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 8,
    height: 56,
  },
  appBarTitle: {
    flex: 1,
    fontWeight: '600',
  },

  // ─── Scroll ───
  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 40,
  },

  // ─── Section Labels ───
  sectionLabel: {
    fontWeight: '600',
    marginTop: 20,
    marginBottom: 12,
  },

  // ─── Inputs ───
  input: {
    marginBottom: 12,
    backgroundColor: 'transparent',
  },
  inputOutline: {
    borderRadius: 12,
  },
  segmentedButtons: {
    marginBottom: 4,
  },

  // ─── Time Row ───
  timeRow: {
    flexDirection: 'row',
    gap: 12,
  },
  timeField: {
    flex: 1,
  },
  timeInput: {
    marginBottom: 12,
    backgroundColor: 'transparent',
  },
  endTimeNote: {
    marginTop: -6,
    marginBottom: 12,
  },

  // ─── Location Toggle ───
  locationToggle: {
    marginBottom: 16,
  },

  // ─── Map Hint ───
  mapHint: {
    textAlign: 'center',
    marginBottom: 12,
    marginTop: -4,
    fontStyle: 'italic',
  },

  // ─── At Home Banner ───
  atHomeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 16,
    marginBottom: 4,
    gap: 12,
  },
  atHomeBannerContent: {
    flex: 1,
    gap: 2,
  },

  // ─── Drills ───
  drillsInput: {
    minHeight: 100,
  },

  // ─── Info Banner ───
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginTop: 4,
    marginBottom: 20,
    gap: 8,
  },
  infoBannerText: {
    flex: 1,
  },

  // ─── Create Button ───
  createButton: {
    borderRadius: 28,
    marginBottom: 12,
  },
  createButtonContent: {
    paddingVertical: 8,
  },
  createButtonLabel: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: 0.3,
  },

  // ─── Footer ───
  footerNote: {
    textAlign: 'center',
    lineHeight: 18,
  },
});
