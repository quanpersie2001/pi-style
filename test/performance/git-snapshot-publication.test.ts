import { afterEach, describe, expect, it, vi } from "vitest";
import { CachedGitProvider } from "../../extension-src/pi-style/app/providers.js";
import { createPiStyleRuntime, PiStyleRuntimeController } from "../../extension-src/pi-style/app/runtime.js";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import type { GitCommandResult, GitCommandRunner } from "../../extension-src/pi-style/domain/providers.js";

const result = (branch: string): GitCommandResult => ({
	stdout: `## ${branch}\nM  staged\n M unstaged\n?? untracked\n`,
	stderr: "",
	code: 0,
});

function deferredRunner() {
	const calls: { resolve: (value: GitCommandResult) => void; signal?: AbortSignal }[] = [];
	let active = 0;
	let maximum = 0;
	const runner: GitCommandRunner = {
		run: (_args, _cwd, _timeout, signal) => {
			active++;
			maximum = Math.max(maximum, active);
			return new Promise((resolve) => {
				calls.push({
					...(signal ? { signal } : {}),
					resolve: (value) => {
						active--;
						resolve(value);
					},
				});
			});
		},
	};
	return {
		runner,
		calls,
		maximum: () => maximum,
		flight: (index: number) => {
			const call = calls[index];
			if (!call) throw new Error(`Missing Git flight ${index}`);
			return call;
		},
	};
}

// Drain promise continuations without timers or real IO.
async function settle() {
	for (let index = 0; index < 8; index++) await Promise.resolve();
}

function runtimeHost(runner: GitCommandRunner) {
	return {
		mode: "rpc" as const,
		hasUI: false,
		cwd: "/repo",
		config: normalizeConfig({}),
		gitRunner: runner,
	};
}

afterEach(() => vi.useRealTimers());

describe("asynchronous Git snapshot publication", () => {
	it("publishes a stale-while-refresh completion without another get", async () => {
		const deferred = deferredRunner();
		let now = 0;
		const provider = new CachedGitProvider(deferred.runner, 10, 800, 100, { now: () => now });
		const publications: string[] = [];
		const unsubscribe = provider.subscribe((_cwd, value) => publications.push(value.branch ?? ""));
		const first = provider.get("/repo");
		deferred.flight(0).resolve(result("initial"));
		await first;
		now = 11;
		expect(await provider.get("/repo")).toMatchObject({ branch: "initial", refreshing: true });
		for (let index = 0; index < 20; index++) await provider.get("/repo");
		expect(deferred.calls).toHaveLength(2);
		deferred.flight(1).resolve(result("latest"));
		await settle();
		expect(publications).toEqual(["initial", "latest"]);
		expect(provider.stats.inFlight).toBe(0);
		expect(deferred.maximum()).toBe(1);
		unsubscribe();
		provider.invalidate("/repo");
		const third = provider.get("/repo");
		deferred.flight(2).resolve(result("unsubscribed"));
		await third;
		expect(publications).toEqual(["initial", "latest"]);
		provider.dispose();
	});

	it("coalesces invalidations during each flight and publishes only the authoritative result", async () => {
		const deferred = deferredRunner();
		const provider = new CachedGitProvider(deferred.runner);
		const publish = vi.fn();
		provider.subscribe(publish);
		const first = provider.get("/repo");
		for (let index = 0; index < 20; index++) provider.invalidate("/repo");
		deferred.flight(0).resolve(result("superseded"));
		await first;
		expect(deferred.calls).toHaveLength(2);
		expect(publish).not.toHaveBeenCalled();
		for (let index = 0; index < 20; index++) {
			provider.invalidate("/repo");
			await provider.get("/repo");
		}
		deferred.flight(1).resolve(result("also-superseded"));
		await settle();
		expect(deferred.calls).toHaveLength(3);
		deferred.flight(2).resolve(result("final"));
		await settle();
		expect(publish).toHaveBeenCalledExactlyOnceWith(
			"/repo",
			expect.objectContaining({
				branch: "final",
				staged: 1,
				unstaged: 1,
				untracked: 1,
				refreshing: false,
			}),
		);
		expect(deferred.maximum()).toBe(1);
		expect(provider.stats.inFlight).toBe(0);
		provider.dispose();
	});

	it("publishes errors and recovery while respecting TTL and error backoff", async () => {
		const deferred = deferredRunner();
		let now = 0;
		const provider = new CachedGitProvider(deferred.runner, 10, 800, 100, { now: () => now });
		const publish = vi.fn();
		provider.subscribe(publish);
		const first = provider.get("/repo");
		deferred.flight(0).resolve(result("initial"));
		await first;
		now = 11;
		await provider.get("/repo");
		deferred.flight(1).resolve({ stdout: "", stderr: "timeout", code: 124 });
		await settle();
		expect(publish).toHaveBeenLastCalledWith(
			"/repo",
			expect.objectContaining({ branch: "initial", error: "timeout", refreshing: false }),
		);
		now = 110;
		await provider.get("/repo");
		expect(deferred.calls).toHaveLength(2);
		now = 111;
		await provider.get("/repo");
		deferred.flight(2).resolve(result("recovered"));
		await settle();
		expect(publish).toHaveBeenLastCalledWith(
			"/repo",
			expect.objectContaining({ branch: "recovered", refreshing: false }),
		);
		expect((await provider.get("/repo")).error).toBeUndefined();
		expect(deferred.calls).toHaveLength(3);
		provider.dispose();
	});

	it("handles a synchronously throwing runner without leaving a stuck flight", async () => {
		const provider = new CachedGitProvider({
			run: () => {
				throw new Error("runner failed");
			},
		});
		const publish = vi.fn();
		provider.subscribe(publish);
		expect(await provider.get("/repo")).toMatchObject({ error: "Error: runner failed" });
		expect(provider.stats.inFlight).toBe(0);
		expect(publish).toHaveBeenCalledOnce();
		provider.dispose();
	});

	it("updates runtime after background reruns and coalesces debounce bursts", async () => {
		vi.useFakeTimers();
		const deferred = deferredRunner();
		const render = vi.fn();
		const runtime = createPiStyleRuntime(runtimeHost(deferred.runner), 1, render);
		deferred.flight(0).resolve(result("initial"));
		await settle();
		expect(runtime.snapshot.git?.branch).toBe("initial");
		for (let index = 0; index < 20; index++) runtime.invalidateGit();
		await vi.advanceTimersByTimeAsync(250);
		expect(deferred.calls).toHaveLength(2);
		for (let index = 0; index < 20; index++) runtime.invalidateGit();
		await vi.advanceTimersByTimeAsync(250);
		expect(deferred.calls).toHaveLength(2);
		deferred.flight(1).resolve(result("superseded"));
		await settle();
		expect(runtime.snapshot.git?.branch).toBe("initial");
		expect(deferred.calls).toHaveLength(3);
		deferred.flight(2).resolve(result("latest"));
		await settle();
		expect(runtime.snapshot.git).toMatchObject({
			branch: "latest",
			staged: 1,
			unstaged: 1,
			untracked: 1,
			refreshing: false,
		});
		expect(render).toHaveBeenCalledTimes(2);
		expect(deferred.maximum()).toBe(1);
		runtime.dispose();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("ignores old cwd, disposed session completions, and pending debounce callbacks", async () => {
		vi.useFakeTimers();
		const deferred = deferredRunner();
		const controller = new PiStyleRuntimeController();
		const previous = controller.start(runtimeHost(deferred.runner));
		previous.invalidateGit();
		const current = controller.start(runtimeHost(deferred.runner));
		expect(deferred.flight(0).signal?.aborted).toBe(true);
		deferred.flight(0).resolve(result("old-session"));
		await settle();
		expect(previous.snapshot.git).toBeUndefined();
		expect(current.snapshot.git).toBeUndefined();
		current.update({ cwd: "/other" });
		deferred.flight(1).resolve(result("old-cwd"));
		await settle();
		expect(current.snapshot.git).toBeUndefined();
		await vi.advanceTimersByTimeAsync(250);
		expect(deferred.calls).toHaveLength(2);
		controller.stop();
		expect(vi.getTimerCount()).toBe(0);
	});
});
