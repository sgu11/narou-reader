export const subtleTransition = { duration: 0.16, ease: "easeOut" } as const;

export function reduceMotionTransition(reduceMotion: boolean) {
  return reduceMotion ? { duration: 0 } : subtleTransition;
}
