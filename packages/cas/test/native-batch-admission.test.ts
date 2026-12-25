import { setImmediate as immediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { createNativeCasBatch } from "../src/native-cas-batch.js";
import type { NativeCasOperation, NativeCasResult } from "../src/native-cas.js";

const result = (): NativeCasResult => ({
  status: "complete",
  created: false,
  bytes: Buffer.from("fresh"),
});

it("freezes ready groups, copies paths and never shares a completed result", async () => {
  const completions: ((results: NativeCasResult[]) => void)[] = [];
  const native = {
    batch: vi.fn(
      () =>
        new Promise<NativeCasResult[]>((resolve) => {
          completions.push(resolve);
        }),
    ),
  };
  const batch = createNativeCasBatch(native),
    operation: [string] = ["/first"];
  const first = batch(operation),
    peer = batch(["/peer"]);
  operation[0] = "/mutated";
  await immediate();
  expect(native.batch).toHaveBeenNthCalledWith(1, [["/first"], ["/peer"]]);
  const late = batch(["/first"]);
  await immediate();
  expect(native.batch).toHaveBeenNthCalledWith(2, [["/first"]]);
  completions[1]!([result()]);
  await late;
  completions[0]!([result(), result()]);
  await Promise.all([first, peer]);
  const again = batch(["/first"]);
  await immediate();
  completions[2]!([result()]);
  await again;
  expect(native.batch).toHaveBeenCalledTimes(3);
});

it("queues what passes one group for the next and keeps four groups at work", async () => {
  const waiting: ((results: NativeCasResult[]) => void)[] = [];
  const native = {
    batch: vi.fn(
      (_operations: readonly NativeCasOperation[]) =>
        new Promise<NativeCasResult[]>((resolve) => {
          waiting.push(resolve);
        }),
    ),
  };
  const batch = createNativeCasBatch(native);
  const paths = Array.from({ length: 70 }, (_, index) => `/body-${index}`);
  const requests = Promise.all(paths.map((path) => batch([path])));
  await immediate();
  expect(native.batch.mock.calls.map(([group]) => group.length)).toEqual([16, 16, 16, 16]);
  const late = batch(["/late"]);
  await immediate();
  expect(native.batch).toHaveBeenCalledTimes(4);
  const answer = (group: number) =>
    waiting[group]!(
      native.batch.mock.calls[group]![0].map(([path]) => ({
        status: "complete",
        created: false,
        bytes: Buffer.from(path),
      })),
    );
  answer(2);
  await immediate();
  expect(native.batch).toHaveBeenCalledTimes(5);
  expect(native.batch.mock.calls[4]![0]).toEqual([
    ...paths.slice(64).map((path) => [path]),
    ["/late"],
  ]);
  for (const group of [4, 3, 1, 0]) answer(group);
  const bodies = (await requests).map((item) =>
    item?.status === "complete" ? item.bytes.toString() : item,
  );
  expect(bodies).toEqual(paths);
  expect(await late).toMatchObject({ bytes: Buffer.from("/late") });
});

it("rejects only the failed group and still runs the groups that waited", async () => {
  const error = new Error("group failure");
  const native = {
    batch: vi
      .fn(async (operations: readonly NativeCasOperation[]) => operations.map(result))
      .mockRejectedValueOnce(error)
      .mockImplementationOnce(() => {
        throw error;
      }),
  };
  const batch = createNativeCasBatch(native);
  const settled = await Promise.allSettled(Array.from({ length: 100 }, () => batch(["/body"])));
  expect(settled.slice(0, 32)).toEqual(Array(32).fill({ status: "rejected", reason: error }));
  expect(settled.slice(32)).toEqual(Array(68).fill({ status: "fulfilled", value: result() }));
  expect(await batch(["/recovered"])).toEqual(result());
});

it("falls back only for a synchronous native capacity rejection", async () => {
  const capacity = Object.assign(new Error("capacity"), { code: "native_cas_capacity" });
  const native = {
    batch: vi
      .fn<(_: readonly NativeCasOperation[]) => Promise<NativeCasResult[]>>()
      .mockImplementationOnce(() => {
        throw capacity;
      })
      .mockRejectedValueOnce(capacity)
      .mockImplementationOnce(() => {
        throw null;
      })
      .mockResolvedValue([result()]),
  };
  const batch = createNativeCasBatch(native);
  expect(await batch(["/body"])).toBeUndefined();
  await expect(batch(["/body"])).rejects.toBe(capacity);
  await expect(batch(["/body"])).rejects.toBeNull();
  expect(await batch(["/body"])).toEqual(result());
});

it.each([
  ["a native throw", new Error("group failure"), "rejected"],
  [
    "a capacity rejection",
    Object.assign(new Error("capacity"), { code: "native_cas_capacity" }),
    "fulfilled",
  ],
])("keeps every place for a group after %s that started no work", async (_, error, status) => {
  // One more than the four groups that work at once: a place lost each time would leave none.
  const refused = 5;
  const native = { batch: vi.fn(async () => [result()]) };
  for (let group = 0; group < refused; group++)
    native.batch.mockImplementationOnce(() => {
      throw error;
    });
  const batch = createNativeCasBatch(native);
  for (let group = 0; group < refused; group++)
    expect((await Promise.allSettled([batch(["/refused"])]))[0]!.status).toBe(status);
  expect(await batch(["/next"])).toEqual(result());
  expect(native.batch).toHaveBeenCalledTimes(refused + 1);
});

it("rejects malformed groups without settling some members as successful", async () => {
  const badResults: unknown[] = [
    undefined,
    [],
    [result()],
    Array(2),
    [result(), { status: "complete", created: false, bytes: Buffer.alloc(65537) }],
    [
      result(),
      {
        status: "failed",
        created: false,
        code: "system_error",
        errno: 0,
        syscall: "read",
        pathIndex: 0,
      },
    ],
  ];
  for (const results of badResults) {
    const batch = createNativeCasBatch({ batch: async () => results as NativeCasResult[] });
    const settled = await Promise.allSettled([batch(["/a"]), batch(["/b"])]);
    expect(settled).toEqual(
      Array.from({ length: 2 }, () =>
        expect.objectContaining({
          status: "rejected",
          reason: expect.objectContaining({ code: "native_cas_invalid_result" }),
        }),
      ),
    );
  }
});

it("settles result-property failures and preserves per-operation errors", async () => {
  const failure = new Error("getter failure");
  const native = {
    batch: vi
      .fn()
      .mockResolvedValueOnce([
        {
          get created() {
            throw failure;
          },
        },
      ])
      .mockResolvedValueOnce([
        {
          status: "failed",
          created: false,
          code: "system_error",
          errno: 2,
          syscall: "lstat",
          pathIndex: 0,
        },
      ]),
  };
  const batch = createNativeCasBatch(native);
  await expect(batch(["/a"])).rejects.toBe(failure);
  expect(await batch(["/a"])).toMatchObject({ status: "failed", errno: 2 });
});

it("keeps paths outside native bounds on ordinary I/O", async () => {
  const native = { batch: vi.fn(async () => [result()]) },
    batch = createNativeCasBatch(native);
  for (const path of ["relative", "/with\0null", "/" + "x".repeat(4095), "/" + "é".repeat(2048)])
    expect(await batch([path])).toBeUndefined();
  expect(native.batch).not.toHaveBeenCalled();
  expect(await batch(["/" + "x".repeat(4094)])).toEqual(result());
});
