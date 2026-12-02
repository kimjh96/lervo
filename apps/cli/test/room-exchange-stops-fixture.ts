// The stops the loop check made on 2026-12-02, as Lervo recorded them (ADR-0697): for each, the turns
// since the stop before it. A turn holds when it ended (UTC), who spoke, who it reached, and what
// it ran, as the transcripts show: "look" for a command that changed nothing Lervo can tell, and
// the change otherwise, at most four for each turn, changes first. No message text is kept.
export type ReplayName =
  "yuna" | "sena" | "haru" | "noel" | "orin" | "bora" | "juno" | "eren" | "mira";

export type StopTurn = readonly [
  at: string,
  by: ReplayName,
  to: readonly ReplayName[],
  ran: readonly string[],
];

export interface RecordedStop {
  /** When Lervo recorded `room.exchange.paused`. */
  readonly stoppedAt: string;
  readonly turns: readonly StopTurn[];
}

export const STOPS_2026_12_02: readonly RecordedStop[] = [
  {
    stoppedAt: "07:52:01",
    turns: [
      ["07:40:21", "yuna", ["sena"], []],
      ["07:40:52", "sena", ["yuna"], ["comment 921", "look 1", "look 2"]],
      ["07:41:04", "sena", ["haru"], []],
      ["07:41:23", "yuna", ["sena"], ["comment 921", "look 3"]],
      ["07:41:37", "haru", ["sena"], ["comment 734", "lervo plan add", "look 4", "look 5"]],
      [
        "07:52:01",
        "sena",
        ["yuna"],
        ["comment 921", "lervo upgrade --apply", "lervo repository release", "lervo plan add"],
      ],
    ],
  },
  {
    stoppedAt: "07:57:27",
    turns: [
      ["07:52:37", "yuna", ["sena"], ["comment 921", "look 21"]],
      ["07:52:42", "yuna", ["sena"], []],
      ["07:57:05", "orin", ["haru", "noel"], ["look 22", "look 23"]],
      ["07:57:22", "haru", ["orin"], ["look 24", "look 25"]],
      ["07:57:27", "orin", ["haru"], []],
    ],
  },
  {
    stoppedAt: "08:02:04",
    turns: [
      ["07:57:50", "yuna", ["haru", "sena"], ["lervo plan add", "look 26"]],
      ["08:00:00", "yuna", ["juno", "sena"], ["look 27"]],
      [
        "08:01:19",
        "juno",
        ["bora", "sena", "yuna"],
        ["lervo workspace start", "lervo plan add", "look 28", "look 29"],
      ],
      [
        "08:01:25",
        "sena",
        ["yuna"],
        ["comment 921", "lervo repository release", "lervo upgrade --apply", "comment 907"],
      ],
      ["08:02:04", "bora", ["juno", "yuna"], ["comment 958", "look 45", "look 46", "look 47"]],
    ],
  },
  {
    stoppedAt: "08:05:37",
    turns: [
      [
        "08:03:00",
        "sena",
        ["haru", "juno", "yuna"],
        ["comment 921", "lervo plan cancel pli_4d053c752d6e68af3abcd456", "look 48", "look 49"],
      ],
      [
        "08:05:04",
        "noel",
        ["bora", "orin", "yuna"],
        [
          "forge run rerun 46820645454",
          "lervo plan start pli_b07348fd051fd9f09b4a7583",
          "commit",
          "forge pr create",
        ],
      ],
      ["08:05:14", "orin", ["sena"], []],
      ["08:05:26", "sena", ["orin"], []],
      ["08:05:34", "bora", ["juno", "noel"], ["comment 963", "look 63", "look 64", "look 65"]],
      ["08:05:37", "orin", ["sena"], []],
    ],
  },
  {
    stoppedAt: "08:07:06",
    turns: [
      [
        "08:06:15",
        "yuna",
        ["noel", "orin", "sena"],
        ["comment 921", "look 66", "look 67", "look 68"],
      ],
      ["08:06:53", "orin", ["sena", "yuna"], ["comment 921", "look 69", "look 70", "look 71"]],
      [
        "08:07:06",
        "juno",
        ["bora", "sena", "yuna"],
        ["lervo workspace send", "lervo workspace start", "lervo plan start", "look 72"],
      ],
    ],
  },
  {
    stoppedAt: "08:07:36",
    turns: [
      [
        "08:07:09",
        "haru",
        ["orin", "yuna"],
        ["lervo plan start pli_e5596b37201df8380d71dc50", "commit", "forge pr create", "look 75"],
      ],
      [
        "08:07:12",
        "noel",
        ["yuna"],
        ["lervo agent memory record", "comment 907", "lervo plan add", "look 84"],
      ],
      ["08:07:14", "sena", ["juno"], ["look 94", "look 95", "look 96", "look 97"]],
      [
        "08:07:26",
        "yuna",
        ["bora", "eren", "haru"],
        ["lervo plan add", "comment 921", "look 105", "look 106"],
      ],
      ["08:07:31", "bora", ["juno", "yuna"], ["look 110"]],
      ["08:07:36", "haru", ["orin", "sena"], ["comment 734"]],
    ],
  },
  {
    stoppedAt: "08:08:26",
    turns: [
      ["08:07:40", "juno", ["yuna"], ["lervo workspace send", "look 111"]],
      ["08:08:00", "haru", ["juno", "yuna"], ["look 112"]],
      ["08:08:19", "yuna", ["haru", "juno", "noel", "sena"], ["comment 921"]],
      [
        "08:08:26",
        "juno",
        ["bora", "haru", "yuna"],
        ["lervo workspace send", "look 113", "look 114"],
      ],
    ],
  },
  {
    stoppedAt: "08:10:29",
    turns: [
      ["08:08:53", "sena", ["noel", "orin"], ["comment 921", "look 94", "look 95", "look 96"]],
      [
        "08:09:19",
        "juno",
        ["haru", "yuna"],
        ["lervo plan start", "lervo workspace send", "look 120"],
      ],
      [
        "08:09:27",
        "sena",
        ["haru", "juno", "orin", "yuna"],
        ["comment 921", "look 121", "look 122"],
      ],
      [
        "08:09:52",
        "yuna",
        ["bora", "haru", "juno", "sena"],
        ["comment 921", "comment 958", "look 123", "look 124"],
      ],
      ["08:10:17", "orin", ["haru"], ["comment 964", "look 127", "look 128", "look 129"]],
      ["08:10:29", "yuna", ["haru", "juno", "noel", "orin", "sena"], ["comment 921"]],
    ],
  },
  {
    stoppedAt: "08:11:19",
    turns: [
      ["08:10:38", "yuna", ["haru"], []],
      ["08:10:49", "juno", ["bora", "haru", "yuna"], ["lervo workspace send", "look 130"]],
      ["08:10:55", "yuna", ["haru", "juno", "orin", "sena"], []],
      ["08:11:04", "bora", ["juno"], []],
      ["08:11:19", "juno", ["haru", "yuna"], ["lervo workspace send"]],
    ],
  },
  {
    stoppedAt: "08:11:45",
    turns: [
      ["08:11:26", "juno", ["yuna"], []],
      ["08:11:43", "yuna", ["haru", "orin", "sena"], ["lervo workspace send"]],
      [
        "08:11:45",
        "orin",
        ["haru", "sena", "yuna"],
        ["comment 921", "look 131", "look 132", "look 133"],
      ],
    ],
  },
  {
    stoppedAt: "08:16:33",
    turns: [
      ["08:11:50", "yuna", ["bora", "juno", "noel"], []],
      ["08:11:54", "orin", ["yuna"], []],
      ["08:12:05", "yuna", ["sena"], []],
      ["08:12:10", "yuna", ["orin"], []],
      [
        "08:13:03",
        "sena",
        ["orin", "yuna"],
        ["lervo repository hold", "comment 921", "look 139", "look 140"],
      ],
      ["08:13:20", "sena", ["orin", "yuna"], ["look 147", "look 148"]],
      ["08:16:33", "yuna", ["noel", "orin", "sena"], ["comment 921", "lervo plan add"]],
    ],
  },
  {
    stoppedAt: "08:17:12",
    turns: [
      ["08:16:37", "yuna", ["orin", "sena"], []],
      [
        "08:16:55",
        "noel",
        ["orin", "sena", "yuna"],
        [
          "lervo plan start pli_6e00d129",
          "lervo plan start pli_6e00d1292a15b84826446411",
          "forge pr create",
          "commit",
        ],
      ],
      ["08:17:12", "juno", ["haru"], ["look 175"]],
    ],
  },
  {
    stoppedAt: "08:18:14",
    turns: [
      ["08:17:19", "yuna", ["noel", "orin"], []],
      ["08:17:26", "yuna", ["noel", "orin"], []],
      ["08:17:42", "orin", ["sena", "yuna"], ["comment 921", "look 176", "look 177", "look 178"]],
      ["08:17:58", "yuna", ["noel", "sena"], ["comment 921"]],
      [
        "08:18:14",
        "noel",
        ["sena", "yuna"],
        [
          "lervo plan start pli_59c6d87861b386862d8b44a9",
          "comment 921",
          "lervo plan add",
          "look 181",
        ],
      ],
    ],
  },
  {
    stoppedAt: "08:19:57",
    turns: [
      ["08:18:40", "noel", ["sena", "yuna"], ["look 188", "look 189"]],
      ["08:19:06", "yuna", ["noel", "sena"], ["look 190", "look 191", "look 192", "look 193"]],
      ["08:19:15", "yuna", ["noel"], []],
      [
        "08:19:28",
        "eren",
        ["bora", "mira", "yuna"],
        ["commit", "forge pr create", "lervo plan start pli_42314e22486a9037eb9afc3e", "look 194"],
      ],
      ["08:19:57", "yuna", ["bora", "eren", "mira"], ["look 214", "look 215"]],
    ],
  },
  {
    stoppedAt: "08:20:46",
    turns: [
      ["08:20:05", "yuna", ["bora", "mira", "sena"], []],
      ["08:20:22", "mira", ["eren", "yuna"], ["comment 967", "look 216", "look 217", "look 218"]],
      ["08:20:31", "bora", ["eren"], ["comment 959", "comment 967", "look 225", "look 226"]],
      ["08:20:46", "yuna", ["mira"], []],
    ],
  },
  {
    stoppedAt: "08:23:04",
    turns: [
      ["08:20:47", "mira", ["eren", "yuna"], []],
      ["08:20:59", "bora", ["yuna"], []],
      ["08:21:17", "yuna", ["sena"], []],
      ["08:21:26", "mira", ["yuna"], []],
      ["08:21:37", "haru", ["bora", "yuna"], ["commit", "look 234", "look 235", "look 236"]],
      ["08:22:07", "orin", ["juno"], ["look 241", "look 242", "look 243", "look 244"]],
      ["08:22:23", "bora", ["haru"], ["comment 968", "look 247", "look 248", "look 249"]],
      [
        "08:23:04",
        "haru",
        ["juno", "sena", "yuna"],
        ["commit", "comment 968", "lervo plan start pli_f1d5525dd07750a4a30fd06d", "comment 964"],
      ],
    ],
  },
  {
    stoppedAt: "08:23:56",
    turns: [
      ["08:23:09", "yuna", ["juno"], []],
      ["08:23:19", "haru", ["yuna"], ["look 255"]],
      [
        "08:23:41",
        "yuna",
        ["bora", "haru", "mira", "noel", "sena"],
        ["lervo plan add", "look 256"],
      ],
      ["08:23:56", "yuna", ["haru"], []],
    ],
  },
  {
    stoppedAt: "08:24:16",
    turns: [
      ["08:24:03", "yuna", ["bora", "mira", "sena"], []],
      ["08:24:07", "haru", ["yuna"], ["look 257"]],
      ["08:24:07", "mira", ["yuna"], ["comment 967", "look 258"]],
      ["08:24:16", "haru", ["yuna"], []],
    ],
  },
  {
    stoppedAt: "08:27:31",
    turns: [
      ["08:24:22", "bora", ["yuna"], ["comment 967", "look 259", "look 260", "look 261"]],
      ["08:24:22", "mira", ["yuna"], ["look 262"]],
      ["08:24:47", "yuna", ["bora", "sena"], ["comment 921", "look 263"]],
      ["08:24:59", "orin", ["juno"], ["look 241", "look 242", "look 243", "look 244"]],
      [
        "08:25:16",
        "eren",
        ["bora", "mira", "yuna"],
        ["forge pr edit 967", "commit", "lervo plan add", "look 264"],
      ],
      ["08:25:37", "orin", ["juno"], ["look 241", "look 242", "look 243", "look 244"]],
      ["08:25:52", "eren", ["bora"], ["look 277"]],
      ["08:26:51", "orin", ["juno"], ["look 241", "look 242", "look 243", "look 244"]],
      [
        "08:27:31",
        "bora",
        ["eren", "yuna"],
        ["comment 959", "lervo plan supersede pli_043def603c6b1533d913a5f1", "look 278"],
      ],
    ],
  },
  // The conversation that repairs the check: one agent spoke three times and nobody answered.
  {
    stoppedAt: "08:21:48",
    turns: [
      ["08:19:30", "juno", ["eren", "orin"], ["commit", "edit 900", "look 900"]],
      ["08:20:16", "juno", ["eren", "haru", "orin"], ["lervo workspace send", "look 901"]],
      ["08:21:48", "juno", ["haru", "orin"], ["look 902"]],
    ],
  },
];

/** The exchange of three agents that told each other that nothing was left, every turn of it. */
export const NOTHING_LEFT_2026_12_02: readonly StopTurn[] = [
  ["00:11:34", "bora", ["haru"], ["look 1 before", "look 2 before", "comment 928"]],
  ["00:11:38", "yuna", ["haru"], ["look 3 before", "look 4 before"]],
  ["00:11:39", "orin", ["haru"], ["look 5 before", "comment 928"]],
  ["00:11:40", "haru", ["orin"], ["comment 928"]],
  ["00:11:42", "orin", ["haru"], []],
  ["00:11:47", "orin", ["haru"], []],
  ["00:12:00", "haru", ["bora", "orin"], ["look 6 before", "look 7 before", "look 8 before"]],
  ["00:12:04", "bora", ["haru"], []],
  ["00:12:07", "haru", ["orin"], []],
  ["00:12:23", "haru", ["bora"], ["lervo plan add"]],
  ["00:12:26", "bora", ["haru"], []],
  ["00:12:30", "haru", ["bora", "yuna"], []],
  ["00:12:34", "yuna", ["haru"], []],
  ["00:12:35", "haru", ["orin"], []],
  ["00:12:36", "bora", ["haru"], []],
  ["00:12:43", "haru", ["orin"], ["look 9 before"]],
  ["00:12:47", "haru", ["orin"], []],
  ["00:12:48", "orin", ["haru"], ["look 10 before", "look 11 before"]],
  ["00:12:52", "orin", ["haru"], []],
  ["00:13:00", "haru", ["bora", "orin"], []],
];
