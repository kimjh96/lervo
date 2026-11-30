// The reply the streaming harness streams: one long agent answer, in the mix of Korean and English
// that Lervo's conversations hold, with every Markdown block the renderer draws. Its text is fixed,
// so two runs lay out the same frames.

const opening = `## 스트리밍 응답을 블록 단위로 다듬기

먼저 결론입니다. **도착한 글자를 늦추지 않고도** 화면이 덜 흔들리게 만들 수 있습니다. 지금은 글자가 하나씩 붙고, 닫히지 않은 \`**\` 같은 기호가 잠깐 그대로 보였다가 서식으로 바뀝니다. 아래에 원인과 바꿀 점을 순서대로 적었습니다.

The short version in English: reveal whole words inside the same 120 ms pace, close the trailing block's syntax as if it had ended, and lex only the block that still grows. Nothing else in the message moves.

### 지금 일어나는 일

1. 도착한 텍스트를 \`motion.duration.pace\` 안에 **글자 단위로** 나눠 보여 줍니다.
2. 매 프레임 메시지 **전체**를 \`marked\`로 다시 해석합니다.
3. 그래서 긴 답일수록 프레임마다 드는 비용이 커지고, *닫히지 않은 서식*이 날것으로 보입니다.
   - 굵은 글씨 기호 \`**\`
   - 반쯤 만들어진 표
   - 코드 펜스
4. 마지막으로, 새 문단이 시작될 때 첫 글자가 한 프레임에 나타납니다.

> 사용자가 본 것은 "타다다닥" 하고 두드리는 느낌이었습니다. 속도 문제가 아니라, 글자가 붙는 단위와 서식이 바뀌는 순간의 문제입니다.
`;

const table = `
### 비교

| 항목 | 지금 | 바꾼 뒤 | 비고 |
| --- | --- | --- | --- |
| 보여 주는 단위 | 글자 | 단어, 한국어는 어절 | 마감은 같은 120 ms |
| 닫히지 않은 \`**\` | 기호가 그대로 보임 | 닫힌 것처럼 그림 | 움직임 없음 |
| 반쯤 만들어진 표 | 세로줄이 글자로 보임 | 처음부터 표로 그림 | 열은 도착한 만큼 |
| 프레임당 해석 | 메시지 전체 | 마지막 블록만 | 끝난 블록은 한 번만 |
| 새 블록 | 한 프레임에 나타남 | \`enter\` 동안 페이드 인 | 위로 오르지 않음 |
| 움직임 줄이기 | 도착한 대로 | 도착한 대로 | 페이드도 없음 |
`;

const code = `
### 구현 스케치

The pacer keeps its deadline and only changes where a frame may stop:

\`\`\`ts
/** Where a frame may stop revealing: after a run of whitespace, never inside a word. */
export function wordBoundary(text: string, from: number, target: number): number {
  let stop = target;
  while (stop < text.length && !isSpace(text.charCodeAt(stop - 1))) stop += 1;
  if (stop < text.length || isSpace(text.charCodeAt(stop - 1))) return stop;
  // The last word may still be growing, so the frame falls back to the word before it.
  let back = target;
  while (back > from && !isSpace(text.charCodeAt(back - 1))) back -= 1;
  return back;
}

export function splitBlocks(source: string, previous?: Split): Split {
  const settled = previous !== undefined && source.startsWith(previous.settledSource)
    ? previous
    : emptySplit;
  const tail = source.slice(settled.settledSource.length);
  const tokens = new Lexer({ gfm: true }).lex(tail);
  const last = tokens.findLastIndex((token) => token.type !== "space");
  return {
    settledSource: settled.settledSource + raw(tokens.slice(0, last)),
    settled: [...settled.settled, ...tokens.slice(0, last)],
    trailing: tokens.slice(last),
  };
}
\`\`\`

그리고 스타일은 한 줄입니다.

\`\`\`css
.fresh {
  animation: lervo-appear var(--motion-duration-enter) var(--motion-easing-fade);
}
\`\`\`
`;

const measures = `
### 측정 계획

측정은 **바꾸기 전과 뒤**를 같은 장면으로 잽니다. 장면은 두 가지입니다.

- 긴 답 하나: 8,000자 이상, 표와 목록과 코드 블록을 포함합니다.
- 에이전트 셋이 동시에 스트리밍하는 방.

각 장면에서 다음을 기록합니다.

1. 프레임 시간의 p50, p95, 최댓값
2. 놓친 프레임 수
3. WebContent 프로세스의 CPU
4. 도착한 글자가 화면에 보이기까지 걸린 시간 ([성능 예산](docs/foundation/ade-convention/performance.md)의 *trail*)

판정 기준은 단순합니다. 세 스트림에서 p95 프레임 시간이 **16.7 ms** 아래에 머물고, CPU가 지금보다 오르지 않으면 넣습니다. ~~수치가 조금 나빠도 넣는다~~는 선택지는 없습니다. 수치가 나쁘면 아무것도 넣지 않습니다.
`;

/** One more section of prose, list, and inline syntax; `round` keeps its text from repeating. */
function section(round: number): string {
  return `
### 세부 사항 ${round}

단어 단위로 보여 주면 한 프레임에 붙는 글자 수가 달라집니다. 예를 들어 \`usePacedText\`가 ${40 + round * 7}자를 받았다면, 지금은 프레임마다 ${5 + round}자쯤을 잘라 보여 주고, 바꾼 뒤에는 그 근처의 **어절 경계**까지 보여 줍니다. A word such as \`ConversationController\` or a path like \`apps/ade/src/features/conversation/view/paced.ts\` never shows half-written, and neither does a [link to the motion specification](docs/specifications/execution/product-surfaces/ade-motion.md).

- **마감은 그대로입니다.** 도착한 글자는 도착한 지 120 ms 안에 모두 보입니다. 단어가 끝나지 않았더라도 마감이 되면 보여 줍니다.
- *닫히지 않은 서식*은 마지막 블록에서만 다룹니다. 끝난 블록은 다시 해석하지 않으므로, 그 위의 글은 한 번 그려진 뒤로 움직이지 않습니다.
- 표는 머리 행이 도착하는 순간부터 표로 그립니다. 구분 행(\`| --- |\`)을 기다리는 동안 세로줄이 글자로 보이지 않습니다.
- 코드 블록은 펜스가 열리면 바로 코드 면으로 그리고, 닫는 펜스는 화면에 나타나지 않습니다.

이 방식의 약점도 적어 둡니다. 띄어쓰기가 없는 긴 문자열, 이를테면 \`${"x".repeat(24 + round)}\` 같은 해시는 끝날 때까지 기다렸다가 한 번에 보입니다. 그래도 마감을 넘기지는 않습니다. Reference-style links whose definition arrives in a later block resolve only when the message is drawn again, which is rare in agent replies.
`;
}

const closing = `
### 다음 단계

1. 프로토타입을 측정 하네스에 올려 수치를 냅니다.
2. 수치가 기준을 넘으면 \`ade-motion.md\`의 "A reply streams"를 고칩니다.
3. Eren이 코드를 검토합니다.

이상입니다. 숫자가 나오면 **넣을지 말지**를 한 줄로 보고하겠습니다.
`;

/** The long reply: at least 8,000 characters with a table, lists, and code blocks. */
export const reply = [
  opening,
  table,
  section(1),
  code,
  section(2),
  measures,
  section(3),
  section(4),
  section(5),
  section(6),
  closing,
].join("");

/** The same generator the page and the driver use: a fixed sequence in [0, 1). */
export function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** One piece of a stream: `text`, due `afterMs` after the piece before it. */
export interface Piece {
  readonly text: string;
  readonly afterMs: number;
}

/**
 * `text` cut the way a provider sends it: pieces of 4 to 40 characters, 15 to 60 ms apart, which
 * split words and Markdown syntax wherever they fall. About 590 characters a second.
 */
export function pieces(text: string, seed: number): Piece[] {
  const next = sequence(seed);
  const cut: Piece[] = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + 4 + Math.floor(next() * 37));
    // A provider sends whole code points.
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff && end < text.length) end += 1;
    cut.push({ text: text.slice(at, end), afterMs: 15 + Math.floor(next() * 46) });
    at = end;
  }
  return cut;
}
