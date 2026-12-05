import { useEffect, useState } from 'react';

/**
 * Which athlete's details are open in the coach's centred pop-up (AthleteDetailModal, mounted
 * once in the coach layout). Any coach screen opens it with openAthleteDetail().
 */
export type AthleteDetailTarget = {
  id: number | string;
  name?: string;
  jersey?: string | null;
  photo?: string | null;
};

let current: AthleteDetailTarget | null = null;
const listeners = new Set<(t: AthleteDetailTarget | null) => void>();

function emit() {
  listeners.forEach((l) => l(current));
}

export function openAthleteDetail(target: AthleteDetailTarget): void {
  current = target;
  emit();
}

export function closeAthleteDetail(): void {
  current = null;
  emit();
}

export function useAthleteDetailTarget(): AthleteDetailTarget | null {
  const [target, setTarget] = useState(current);
  useEffect(() => {
    listeners.add(setTarget);
    setTarget(current);
    return () => {
      listeners.delete(setTarget);
    };
  }, []);
  return target;
}
