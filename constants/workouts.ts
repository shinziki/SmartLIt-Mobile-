import { DrillCategory } from './regimes';

/**
 * Drills a coach can pick for each drill type.
 *
 * Every drill here is a simple movement the watch can measure by itself: the
 * drill type decides which watch sensors run (see CATEGORY_SENSOR_PROFILE in
 * sensorProfiles.ts), so only add a drill to a type whose sensors can track it.
 */

/** Animation used for the drill's card in WorkoutCarousel */
export type WorkoutMotionKind =
    | 'jog'
    | 'wobble'
    | 'hop'
    | 'slide'
    | 'sprint'
    | 'pulse'
    | 'press';

export interface WorkoutSuggestion {
    /** Sub-group within the drill type, shown on the card (e.g. Plyometrics: "Box drills") */
    group?: string;
    name: string;
    description: string;
    /** Rough time a coach might give it (a guide only; the coach sets the real duration) */
    minutes: number;
    icon: string;
    motion: WorkoutMotionKind;
}

export const WORKOUT_SUGGESTIONS: Record<DrillCategory, WorkoutSuggestion[]> = {
    // Step counter + heart rate
    'Warm-up': [
        {
            name: 'Brisk walk',
            description: 'Walk at a quick pace, swinging your arms naturally.',
            minutes: 3,
            icon: 'walk',
            motion: 'jog',
        },
        {
            name: 'Light jog',
            description: 'Easy jog at a pace where you can still talk.',
            minutes: 5,
            icon: 'run',
            motion: 'jog',
        },
    ],

    // Step counter + cadence: distance, speed and heart rate
    Running: [
        {
            name: 'Steady run',
            description: 'Run at an even, moderate pace without stopping.',
            minutes: 10,
            icon: 'run',
            motion: 'jog',
        },
        {
            name: 'Tempo run',
            description: 'Run at a hard but controlled pace you can hold for the whole time.',
            minutes: 8,
            icon: 'run-fast',
            motion: 'sprint',
        },
        {
            name: 'Sprint intervals',
            description: 'Sprint for about 20 seconds, walk for 40 seconds, and repeat.',
            minutes: 8,
            icon: 'run-fast',
            motion: 'sprint',
        },
        {
            name: 'Shuttle runs',
            description: 'Sprint to a marker about 20 m away, touch the line and sprint back.',
            minutes: 6,
            icon: 'swap-horizontal',
            motion: 'sprint',
        },
    ],

    // Accelerometer rep counting (steps off)
    Strength: [
        {
            name: 'Push-ups',
            description: 'Lower your chest to the floor and press back up with a straight body.',
            minutes: 3,
            icon: 'arm-flex',
            motion: 'press',
        },
        {
            name: 'Sit-ups',
            description: 'Hands behind your head, elbows out: sit all the way up and lower back down. Each full sit-up is one rep.',
            minutes: 3,
            icon: 'human',
            motion: 'press',
        },
        {
            name: 'Squats',
            description: 'Arms out in front, sit back until thighs are level, then stand up.',
            minutes: 3,
            icon: 'human-handsdown',
            motion: 'press',
        },
        {
            name: 'Lunges',
            description: 'Step forward and lower the back knee, alternating legs each rep.',
            minutes: 3,
            icon: 'walk',
            motion: 'press',
        },
        {
            name: 'Jumping jacks',
            description: 'Jump feet apart while raising your arms overhead, then back together.',
            minutes: 2,
            icon: 'human-handsup',
            motion: 'wobble',
        },
        {
            name: 'Burpees',
            description: 'Drop to a push-up position, jump your feet back in and stand up tall.',
            minutes: 3,
            icon: 'weight-lifter',
            motion: 'press',
        },
    ],

    // Accelerometer jump detection + ground-contact time, gyroscope, barometer, heart rate.
    // Grouped by the standard plyometric progression (jumps in place, standing jumps,
    // bounds, box drills). Lower body only: upper-body
    // plyometrics (med-ball throws, clap push-ups) move only the arms, which the watch can't
    // tell apart from the same arm movement without the ball or the push-up.
    // The watch picks how to verify each one from its name (PlyoStyle in WorkoutSensorTracker.kt):
    // keep the words it keys on (hop, bound, split, continuous, standing, box, depth, skater,
    // lateral bound, jump squat…).
    Plyometrics: [
        {
            group: 'Jumps in place',
            name: 'Jump squats',
            description: 'Squat down, swing your arms up and jump as high as you can, land softly back into the squat and go again.',
            minutes: 2,
            icon: 'human-male-height',
            motion: 'hop',
        },
        {
            group: 'Standing jumps',
            name: 'Tuck jumps',
            description: 'Hold your hands out at chest height and jump, driving both knees up to touch them. Land, reset and repeat.',
            minutes: 2,
            icon: 'arrow-collapse-up',
            motion: 'hop',
        },
        {
            group: 'Bounds',
            name: 'Skater bounds',
            description: 'Bound sideways from one leg to the other, landing on the outside leg and pushing straight back.',
            minutes: 3,
            icon: 'swap-horizontal',
            motion: 'hop',
        },
        {
            group: 'Bounds',
            name: 'Lateral bounds',
            description: 'Push off one leg and bound sideways as far as you can, stick the landing on the other leg for a second, then bound back.',
            minutes: 3,
            icon: 'arrow-left-right-bold',
            motion: 'hop',
        },
        {
            group: 'Box drills',
            name: 'Box jumps',
            description: 'Jump from both feet onto a box (30-75 cm), land softly standing tall, then step down and reset.',
            minutes: 4,
            icon: 'cube-outline',
            motion: 'hop',
        },
        {
            group: 'Box drills',
            name: 'Single-leg box jumps',
            description: 'Jump from one leg onto a low box, land on the same leg, step down and reset. Switch legs.',
            minutes: 4,
            icon: 'cube-outline',
            motion: 'hop',
        },
    ],

    // Heart-rate recovery + step counter
    'Cool-down': [
        {
            name: 'Easy walk',
            description: 'Walk slowly to bring your heart rate down gradually.',
            minutes: 3,
            icon: 'walk',
            motion: 'jog',
        },
        {
            name: 'Static stretching',
            description: 'Hold each stretch about 30 seconds: hamstrings, quads, calves and shoulders.',
            minutes: 6,
            icon: 'yoga',
            motion: 'wobble',
        },
        {
            name: 'Deep breathing',
            description: 'Sit or lie down and take slow breaths until your pulse settles.',
            minutes: 2,
            icon: 'lungs',
            motion: 'pulse',
        },
    ],
};
