// The scenes of the questions harness (approved mockup "B", pli_bfbc69c6): the agents, the questions
// they ask, and what each session of the room holds. `main.tsx` shows them.
import type { AgentSummary, Choices, ConversationItem } from "@lervo/session-host-contract";

const HOUR = 3_600_000;
/** When the page opened, which every scene counts back from. */
export const NOW = Date.now();

const agent = (agentId: string, displayName: string, roleName: string): AgentSummary => ({
  agentId,
  displayName,
  roleId: "builtin:product-owner",
  roleName,
  status: "active",
  origin: "team",
  revision: 1,
  mark: null,
});

export const AGENTS = [
  agent("agt_yuna", "Yuna", "Product Owner"),
  agent("agt_eren", "Eren", "ADE Engineer"),
  agent("agt_sena", "Sena", "Release and Host Operations"),
];

let order = 0;
const at = (ms: number) => ({
  itemId: `i${(order += 1)}`,
  createdAtMs: ms,
  state: "complete" as const,
});
export const said = (ms: number, text: string): ConversationItem => ({
  kind: "agent_message",
  ...at(ms),
  text,
});
export const owner = (ms: number, text: string): ConversationItem => ({
  kind: "user_message",
  ...at(ms),
  text,
});
export const asked = (ms: number, choices: Choices): ConversationItem => ({
  kind: "question",
  ...at(ms),
  text: choices.questions.map((each) => each.question).join("\n"),
  choices,
});

export const YUNA: Choices = {
  requestId: "req_yuna",
  questions: [
    {
      question: "묶음 출시를 언제 할까요?",
      header: "Release",
      multiSelect: false,
      options: [
        { label: "지금 바로", description: "남은 PR 없이 지금 main으로 내요" },
        { label: "#1163 머지 뒤", description: "10분쯤 뒤예요" },
        { label: "내일 아침", description: "오늘 밤 머지를 다 모아서 내요" },
      ],
    },
    {
      question: "재시작은 언제가 좋으세요?",
      header: "Restart",
      multiSelect: false,
      options: [
        { label: "출시 직후", description: "진행 중인 차례가 멈춰요" },
        { label: "에이전트 차례가 끝난 뒤", description: "멈추는 차례가 없어요" },
        { label: "제가 직접 누를게요", description: "사이드바의 Restart를 쓰세요" },
      ],
    },
    {
      question: "출시 노트에 무엇을 넣을까요? 여러 개 골라도 돼요.",
      header: "Notes",
      multiSelect: true,
      options: [
        { label: "CLI 변경", description: "" },
        { label: "ADE 변경", description: "" },
        { label: "알려진 문제", description: "" },
      ],
    },
  ],
};

const SENA: Choices = {
  requestId: "req_sena",
  questions: [
    {
      question: "출시하고 나서 재시작 안내를 어디로 보낼까요?",
      header: "Notice",
      multiSelect: false,
      options: [
        { label: "이 대화", description: "" },
        { label: "Owner questions", description: "" },
      ],
    },
  ],
};

export type Scene = "B" | "L1" | "L2" | "L3";

interface Lanes {
  lead: ConversationItem[];
  eren: ConversationItem[];
  sena: ConversationItem[];
}

/** Each scene's sessions, as the mockup draws them. */
export function lanesOf(scene: Scene): Lanes {
  order = 0;
  const start = scene === "B" ? NOW - 10 * 60_000 : NOW - 2 * HOUR - 10 * 60_000;
  const lanes: Lanes = {
    eren: [said(start, "#1163 검사가 거의 끝났어요. 초록이 되면 바로 합칠게요.")],
    sena: [
      said(
        start + 30_000,
        "출시 준비 PR은 main 검사가 통과하면 저절로 열려요. 열리면 알려드릴게요.",
      ),
    ],
    lead: [
      owner(start + 60_000, "좋아. 남은 PR 다 넣고 한 번에 내자."),
      said(
        start + 90_000,
        "네, 남은 PR은 #1163, #1156, #1102 세 개예요. 셋 다 리뷰는 끝났고 검사만 남았어요.\n\n#1102는 #1098 위에 있어서 마지막에 합쳐요.",
      ),
    ],
  };
  lanes.eren.push(said(start + 120_000, '#1163은 표의 "창" 줄까지 고쳐서 다시 올렸어요.'));
  lanes.sena.push(said(start + 150_000, "출시하고 나서 재시작 안내를 어디로 보낼까요?"));
  lanes.sena.push(asked(start + 151_000, SENA));
  if (scene !== "B") lanes.sena.push(owner(start + 160_000, "이 대화"));
  lanes.lead.push(said(start + 180_000, "출시 전에 세 가지만 정해 주세요."));
  lanes.lead.push(asked(start + 181_000, YUNA));
  if (scene === "B") return lanes;
  const later = start + 181_000;
  lanes.eren.push(said(later + 20 * 60_000, "#1163 합쳤어요(`eed4134`)."));
  lanes.sena.push(
    said(later + 25 * 60_000, "main 검사가 돌고 있어요. 끝나면 출시 준비 PR이 열려요."),
  );
  if (scene === "L2") {
    lanes.lead.push(
      owner(
        later + 2 * HOUR + 60_000,
        "#1163 머지 뒤\nSena가 알려 주면 제가 누를게요\nCLI 변경, ADE 변경",
      ),
    );
    lanes.lead.push(
      said(
        later + 2 * HOUR + 90_000,
        "고마워요. #1163이 들어갔으니 main 검사가 끝나는 대로 낼게요.",
      ),
    );
  }
  if (scene === "L3")
    lanes.lead.push(
      said(
        later + 2 * HOUR,
        "#1163까지 다 들어와서 남은 걸 기다릴 필요가 없어졌어요. 질문은 거둘게요. 재시작은 출시 뒤에 따로 여쭐게요.",
      ),
    );
  return lanes;
}
