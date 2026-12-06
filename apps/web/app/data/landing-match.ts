/**
 * Real timeline of one replay (daemon-python/tests/fixtures/replays/braxis-holdout),
 * trimmed to what the landing hero draws. "mine" is the side of the player who
 * uploaded the game, "theirs" the opposing team -- the same blue/red split as the
 * match scoreboard. Static on purpose: the landing is prerendered (SSG), so it
 * never calls the API.
 */
export const LANDING_MATCH = {
  mapName: "Braxis Holdout",
  durationSeconds: 987,
  /** Average team level over time: [seconds, mine, theirs]. A level holds until the next point. */
  levels: [
    [0, 1, 1], [54, 2, 1], [69, 2, 2], [91, 2, 3], [103, 3, 3], [122, 3, 4], [128, 4, 4],
    [158, 5, 4], [161, 5, 5], [184, 6, 5], [196, 6, 6], [236, 7, 6], [254, 7, 7], [279, 8, 7],
    [302, 9, 7], [329, 9, 8], [337, 10, 8], [392, 11, 8], [395, 11, 9], [431, 11, 10],
    [447, 12, 10], [497, 12, 11], [504, 13, 11], [547, 14, 11], [594, 15, 11], [599, 15, 12],
    [649, 16, 12], [665, 16, 13], [744, 17, 13], [746, 17, 14], [764, 17, 15], [782, 17, 16],
    [839, 18, 16], [893, 18, 17], [915, 19, 17],
  ] as ReadonlyArray<readonly [number, number, number]>,
  deathsMine: [76, 80, 104, 108, 173, 424, 746, 760, 764, 773, 907, 940],
  deathsTheirs: [
    20, 20, 21, 121, 174, 217, 251, 300, 314, 347, 411, 411, 464, 474, 539, 542, 611, 681, 698,
    737, 762, 777, 839, 848, 939, 941,
  ],
  /** Structures destroyed on each side's line (gates, towers, bastions). */
  structuresMine: [897, 900, 910],
  structuresTheirs: [150, 162, 162, 190, 278, 278, 304, 304, 313, 341, 346, 519, 520, 592, 592, 600, 906],
  coreFallSeconds: 950,
  /** The turning point the hero annotates: a lost fight lets the opponents climb back. */
  swing: { leadAt: 744, from: 746, to: 782 },
} as const;
