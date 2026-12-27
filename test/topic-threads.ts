// Invented threads about a garden: five subjects with eight threads each. Every brief has
// words of its subject, and sentences that no two threads of a subject share.
const SUBJECTS = {
  seeds: {
    words: ["bean", "sowing", "packet", "price", "supplier", "variety", "photo", "booklet"],
    titles: [
      "Seed catalogue shows sold-out beans",
      "Sort the seed catalogue by sowing month",
      "Seed catalogue search misses plurals",
      "Print the seed catalogue as a booklet",
      "Prices in the seed catalogue",
      "Seed packets without a photo",
      "Import last year's seed catalogue",
      "Seed catalogue in Danish",
    ],
  },
  greenhouse: {
    words: ["motor", "humidity", "pane", "frost", "hinge", "thermometer", "roof", "heater"],
    titles: [
      "Greenhouse vents open too late",
      "Keep the greenhouse vents shut in rain",
      "Quieter motor for the greenhouse vents",
      "Frost alarm for the greenhouse",
      "Greenhouse vents jam on hot days",
      "Humidity graph for the greenhouse",
      "Greenhouse vents after a power cut",
      "Wind limit for greenhouse vents",
    ],
  },
  birds: {
    words: ["feeder", "lens", "clip", "species", "robin", "finch", "nest", "squirrel"],
    titles: [
      "Bird camera misses the robins",
      "Night mode for the bird camera",
      "Bird camera mistakes squirrels for owls",
      "Share clips from the bird camera",
      "Bird camera sleeps after an hour",
      "Robins trigger the bird camera twice",
      "Bird camera clock is an hour off",
      "Count the finches at the feeder",
    ],
  },
  water: {
    words: ["hose", "drip", "tank", "litre", "valve", "soil", "sprinkler", "pump"],
    titles: [
      "Watering plan skips the herb beds",
      "Rain pauses the watering plan",
      "Watering plan for two weeks away",
      "Leak in the drip hose",
      "Watering plan drowns the cactus",
      "Tank level in the watering plan",
      "Drip hose loses pressure at noon",
      "Watering plan per bed",
    ],
  },
  shed: {
    words: ["door", "card", "latch", "badge", "visitor", "keypad", "padlock", "bolt"],
    titles: [
      "Shed lock rejects the new key card",
      "Key cards for the shed lock expire",
      "Shed lock log shows nobody",
      "Open the shed lock from the phone",
      "Shed lock beeps at night",
      "Lost key card opens the shed",
      "Shed lock battery warning",
      "Lend a key card for a weekend",
    ],
  },
} as const;
export type Subject = keyof typeof SUBJECTS;

const SENTENCES = [
  (a: string, b: string) => `Measure the ${a} twice, and compare it with the ${b}.`,
  (a: string, b: string) => `Yesterday the ${a} worked, but neither it nor the ${b} reacts today.`,
  (a: string, b: string) => `Neighbours complain about the ${a}; the ${b} seems innocent.`,
  (a: string, b: string) => `Photograph the ${a} before you touch the ${b}.`,
  (a: string, b: string) => `Somebody replaced the ${a} in spring and forgot the ${b}.`,
  (a: string, b: string) => `Our ${a} is older than the ${b}, so be careful.`,
  (a: string, b: string) => `Explain in plain words how the ${a} moves the ${b}.`,
  (a: string, b: string) => `Compare two ways to fasten the ${a} to the ${b}.`,
];

export interface GardenThread {
  id: string;
  subject: Subject;
  title: string;
  brief: string;
}

export const gardenThreads = (): GardenThread[] =>
  (Object.keys(SUBJECTS) as Subject[]).flatMap((subject) => {
    const { titles, words } = SUBJECTS[subject];
    return titles.map((title, index) => {
      const word = (step: number) => words[(index + step) % words.length]!;
      const sentence = (step: number) => SENTENCES[(index + step) % SENTENCES.length]!;
      return {
        id: `thr_${subject}_${index}`,
        subject,
        title,
        brief: `${sentence(0)(word(0), word(1))} ${sentence(3)(word(2), word(5))}`,
      };
    });
  });

/** Rules that every one of these threads could be started with. */
export const HOUSE_RULES = `
Before you start, read the notes in the porch and ask when anything is unclear.
Never leave the gate open, and put every tool back where you found it.
When you are done, write a short report with photographs and wait for an answer.`;
