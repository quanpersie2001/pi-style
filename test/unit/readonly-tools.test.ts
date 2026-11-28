import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import piStyleExtension, { __setCompatibilityTestHooks } from "../../extension-src/pi-style/pi/index.js";
import { FakePiHost } from "../helpers/fake-pi-host.js";

function tool(name: string) {
	return { name };
}

describe("pi-style read-only tool activation", () => {
	const hosts: FakePiHost[] = [];
	let enabled = true;
	let reset: () => void;
	beforeEach(() => {
		enabled = true;
		vi.stubEnv("PI_TEAMS_CHILD", "0");
		vi.useFakeTimers();
		reset = __setCompatibilityTestHooks({
			filePort: {
				read: async () => JSON.stringify({ piStyle: { enabled, startup: { mode: "off" } } }),
				writeAtomic: async () => {},
			},
			paths: () => ({ globalPath: "global", projectPath: "project" }),
		});
	});
	afterEach(async () => {
		for (const host of hosts.splice(0)) await host.sessionShutdown();
		reset();
		vi.unstubAllEnvs();
		vi.useRealTimers();
	});
	const createHost = (optIn?: boolean) => {
		const host = new FakePiHost({
			...(optIn === undefined ? {} : { flags: { "pi-style-readonly-tools": optIn } }),
		});
		hosts.push(host);
		return host;
	};

	it("preserves an explicitly restricted tool set by default", async () => {
		const host = createHost();
		host.allTools = [tool("read"), tool("bash"), tool("grep"), tool("find"), tool("ls")];
		host.activeTools = ["read"];
		piStyleExtension(host.extensionApi);
		await host.sessionStart();
		expect(host.activeTools).toEqual(["read"]);
		expect(host.registeredFlags.get("pi-style-readonly-tools")).toMatchObject({ default: false });
	});

	it("activates grep/find/ls only when explicitly opted in", async () => {
		const host = createHost(true);
		host.allTools = [tool("read"), tool("bash"), tool("edit"), tool("write"), tool("grep"), tool("find"), tool("ls")];
		host.activeTools = ["read", "bash", "edit", "write"];
		piStyleExtension(host.extensionApi);
		await host.sessionStart();
		expect(host.activeTools).toEqual(["read", "bash", "edit", "write", "grep", "find", "ls"]);
	});

	it("leaves already active tools unchanged and preserves extension tools", async () => {
		const host = createHost(true);
		host.allTools = [tool("grep"), tool("find"), tool("ls"), tool("custom")];
		host.activeTools = ["custom", "grep", "find", "ls"];
		piStyleExtension(host.extensionApi);
		await host.sessionStart();
		expect(host.activeTools).toEqual(["custom", "grep", "find", "ls"]);
	});

	it("does not add tools that are not registered", async () => {
		const host = createHost(true);
		host.allTools = [tool("read"), tool("ls")];
		host.activeTools = ["read"];
		piStyleExtension(host.extensionApi);
		await host.sessionStart();
		expect(host.activeTools).toEqual(["read", "ls"]);
	});

	it("respects an explicitly false flag", async () => {
		const host = createHost(false);
		host.allTools = [tool("grep"), tool("find"), tool("ls")];
		host.activeTools = ["read"];
		piStyleExtension(host.extensionApi);
		await host.sessionStart();
		expect(host.activeTools).toEqual(["read"]);
	});

	it("does not activate tools when globally disabled, even with opt-in", async () => {
		enabled = false;
		const host = createHost(true);
		host.allTools = [tool("grep"), tool("find"), tool("ls")];
		host.activeTools = ["read"];
		piStyleExtension(host.extensionApi);
		await host.sessionStart();
		expect(host.activeTools).toEqual(["read"]);
	});

	it("preserves a specialist child's parent-owned allowlist even with opt-in", async () => {
		const previous = process.env.PI_TEAMS_CHILD;
		process.env.PI_TEAMS_CHILD = "1";
		try {
			const host = createHost(true);
			host.allTools = [tool("read"), tool("bash"), tool("grep"), tool("find"), tool("ls")];
			host.activeTools = ["read", "bash"];
			piStyleExtension(host.extensionApi);
			await host.sessionStart();
			expect(host.activeTools).toEqual(["read", "bash"]);
		} finally {
			if (previous === undefined) delete process.env.PI_TEAMS_CHILD;
			else process.env.PI_TEAMS_CHILD = previous;
		}
	});
});
