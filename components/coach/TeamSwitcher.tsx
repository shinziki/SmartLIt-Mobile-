import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet } from 'react-native';
import { Button, Divider, Menu, useTheme } from 'react-native-paper';
import { useCoachTeams } from '@/lib/coachTeams';

/**
 * Which team the coach is looking at. Every coach screen shows one team at a time;
 * this chip switches between the coach's teams and leads to team management.
 * `onChange` lets the screen reload right away for the new team.
 */
export default function TeamSwitcher({ onChange }: { onChange?: (teamId: number) => void }) {
  const theme = useTheme();
  const router = useRouter();
  const { teams, activeTeam, setActiveTeamId } = useCoachTeams();
  const [open, setOpen] = useState(false);

  const label = activeTeam?.name ?? (teams.length ? 'Choose team' : 'Create a team');

  const choose = async (teamId: number) => {
    setOpen(false);
    if (teamId === activeTeam?.id) return;
    await setActiveTeamId(teamId);
    onChange?.(teamId);
  };

  const manage = () => {
    setOpen(false);
    router.push('/coach/teams' as any);
  };

  if (!teams.length) {
    return (
      <Button mode="contained-tonal" compact icon="account-group-outline" onPress={manage} style={styles.chip}>
        {label}
      </Button>
    );
  }

  return (
    <Menu
      visible={open}
      onDismiss={() => setOpen(false)}
      anchorPosition="bottom"
      anchor={
        <Button
          mode="contained-tonal"
          compact
          icon="chevron-down"
          contentStyle={styles.chipContent}
          onPress={() => setOpen(true)}
          style={styles.chip}
          labelStyle={styles.chipLabel}
          accessibilityLabel={`Team: ${label}. Switch team`}
        >
          {label}
        </Button>
      }
    >
      {teams.map((t) => (
        <Menu.Item
          key={t.id}
          title={t.name}
          leadingIcon={t.id === activeTeam?.id ? 'check' : 'account-group-outline'}
          titleStyle={t.id === activeTeam?.id ? { color: theme.colors.primary, fontWeight: '600' } : undefined}
          onPress={() => choose(t.id)}
        />
      ))}
      <Divider />
      <Menu.Item title="Manage teams & codes" leadingIcon="cog-outline" onPress={manage} />
    </Menu>
  );
}

const styles = StyleSheet.create({
  chip: { borderRadius: 20, maxWidth: 200 },
  chipContent: { flexDirection: 'row-reverse' },
  chipLabel: { marginHorizontal: 12 },
});
