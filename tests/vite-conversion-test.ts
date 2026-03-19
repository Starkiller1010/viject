import { type ChildProcess, execSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");
const vijectBin = resolve(projectRoot, "bin", "viject.js");

describe("CRA to Vite conversion", () => {
	let tmpDir: string;
	let appDir: string;

	beforeAll(() => {
		// Build viject so bin/viject.js uses the latest source
		execSync("npm run build", { cwd: projectRoot, stdio: "pipe" });

		// Create a temp directory for the test project
		tmpDir = mkdtempSync(join(tmpdir(), "viject-test-"));
		appDir = join(tmpDir, "test-app");

		// Scaffold a new CRA project
		execSync(`npx create-react-app ${appDir}`, {
			stdio: "pipe",
			timeout: 180_000,
		});

		// Ensure git is initialized with a clean commit (CRA usually does
		// this automatically, but fall back in case it didn't)
		try {
			execSync("git status", { cwd: appDir, stdio: "pipe" });
		} catch {
			execSync(
				'git init && git add -A && git -c user.name="test" -c user.email="test@test.com" commit -m "Initial commit"',
				{ cwd: appDir, stdio: "pipe" },
			);
		}

		// Add a .env file with a custom port to the CRA project
		writeFileSync(join(appDir, ".env"), "PORT=4000\n");
		execSync(
			'git add .env && git -c user.name="test" -c user.email="test@test.com" commit -m "Add custom port"',
			{ cwd: appDir, stdio: "pipe" },
		);

		// Run viject to convert CRA → Vite
		execSync(`node ${vijectBin}`, {
			cwd: appDir,
			stdio: "pipe",
		});

		// Install the new dependencies added by viject
		execSync("npm install", {
			cwd: appDir,
			stdio: "pipe",
			timeout: 180_000,
		});
	}, 600_000);

	afterAll(() => {
		// Clean up the temp project directory
		if (tmpDir && existsSync(tmpDir)) {
			rmSync(tmpDir, { recursive: true, force: true });
		}

		// Uninstall create-react-app globally (if present)
		try {
			execSync("npm uninstall -g create-react-app", { stdio: "pipe" });
		} catch {
			// Not globally installed, nothing to remove
		}

		// Remove create-react-app from the npx cache
		const npxCachePath = join(homedir(), ".npm", "_npx");
		if (existsSync(npxCachePath)) {
			for (const entry of readdirSync(npxCachePath)) {
				const pkgPath = join(
					npxCachePath,
					entry,
					"node_modules",
					"create-react-app",
				);
				if (existsSync(pkgPath)) {
					rmSync(join(npxCachePath, entry), { recursive: true, force: true });
				}
			}
		}
	});

	it("should create a vite config file", () => {
		const hasViteConfig =
			existsSync(join(appDir, "vite.config.js")) ||
			existsSync(join(appDir, "vite.config.ts"));
		expect(hasViteConfig).toBe(true);
	});

	it("should move index.html to the project root", () => {
		expect(existsSync(join(appDir, "index.html"))).toBe(true);
		expect(existsSync(join(appDir, "public", "index.html"))).toBe(false);
	});

	it("should add vite dependencies to package.json", () => {
		const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf-8"));
		expect(pkg.devDependencies).toHaveProperty("vite");
		expect(pkg.devDependencies).toHaveProperty("@vitejs/plugin-react");
	});

	it("should update scripts to use vite", () => {
		const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf-8"));
		expect(pkg.scripts.dev).toBe("vite");
		expect(pkg.scripts.build).toContain("vite build");
	});

	it("should convert JS files with JSX to .jsx extension", () => {
		expect(existsSync(join(appDir, "src", "App.jsx"))).toBe(true);
		expect(existsSync(join(appDir, "src", "index.jsx"))).toBe(true);
		expect(existsSync(join(appDir, "src", "App.js"))).toBe(false);
		expect(existsSync(join(appDir, "src", "index.js"))).toBe(false);
	});

	it("should inject module script tag into index.html", () => {
		const html = readFileSync(join(appDir, "index.html"), "utf-8");
		expect(html).toContain('<script type="module" src="src/index"></script>');
	});

	it("should build successfully with vite", () => {
		execSync("npx vite build", {
			cwd: appDir,
			stdio: "pipe",
			timeout: 60_000,
		});

		expect(existsSync(join(appDir, "build"))).toBe(true);
	}, 120_000);

	it("should serve the built app with vite preview", async () => {
		// Ensure build output exists (from previous test)
		if (!existsSync(join(appDir, "build"))) {
			execSync("npx vite build", {
				cwd: appDir,
				stdio: "pipe",
				timeout: 60_000,
			});
		}

		let server: ChildProcess | undefined;

		try {
			server = spawn(
				"npx",
				["vite", "preview", "--port", "4173", "--strictPort"],
				{ cwd: appDir, stdio: "pipe" },
			);

			// Wait for the preview server to print its local URL
			await new Promise<void>((resolvePromise, reject) => {
				const timeout = setTimeout(() => {
					reject(
						new Error("Vite preview server did not start within 15 seconds"),
					);
				}, 15_000);

				if (server?.stdout) {
					server.stdout.on("data", (data: Buffer) => {
						if (data.toString().includes("Local")) {
							clearTimeout(timeout);
							resolvePromise();
						}
					});
				}

				if (server) {
					server.on("error", (err) => {
						clearTimeout(timeout);
						reject(err);
					});
				}
			});

			// Verify the server responds with the React app's HTML
			const response = await fetch("http://localhost:4173");
			expect(response.ok).toBe(true);

			const html = await response.text();
			expect(html).toContain('<div id="root">');
		} finally {
			if (server) {
				server.kill();
				await new Promise<void>((resolvePromise) => {
					if (server) {
						server.on("close", resolvePromise);
					}
					setTimeout(resolvePromise, 3_000);
				});
			}
		}
	}, 60_000);

	it("should respect --host CLI option on the dev server", async () => {
		let server: ChildProcess | undefined;
		const port = 5173;

		try {
			server = spawn(
				"npx",
				["vite", "--host", "127.0.0.1", "--port", String(port)],
				{ cwd: appDir, stdio: "pipe" },
			);

			// Collect stdout so we can verify the bound host
			let stdout = "";

			// Wait for the dev server to print its local URL
			await new Promise<void>((resolvePromise, reject) => {
				const timeout = setTimeout(() => {
					reject(new Error("Vite dev server did not start within 30 seconds"));
				}, 30_000);

				if (server?.stdout) {
					server.stdout.on("data", (data: Buffer) => {
						stdout += data.toString();
						if (stdout.includes("Local")) {
							clearTimeout(timeout);
							resolvePromise();
						}
					});
				}

				if (server) {
					server.on("error", (err) => {
						clearTimeout(timeout);
						reject(err);
					});
				}
			});

			// Verify the server output reflects the --host value
			expect(stdout).toContain("127.0.0.1");

			// Verify the app is accessible on the specified host and port
			const response = await fetch(`http://127.0.0.1:${port}`);
			expect(response.ok).toBe(true);

			const html = await response.text();
			expect(html).toContain('<div id="root">');
		} finally {
			if (server) {
				server.kill();
				await new Promise<void>((resolvePromise) => {
					if (server) {
						server.on("close", resolvePromise);
					}
					setTimeout(resolvePromise, 3_000);
				});
			}
		}
	}, 60_000);

	it("should use the port from .env configuration after conversion", async () => {
		const configPort = 4000;

		// Verify .env survived the viject conversion
		const envContent = readFileSync(join(appDir, ".env"), "utf-8");
		expect(envContent).toContain(`PORT=${configPort}`);

		// Verify the generated vite config contains devServerPlugin which
		// reads PORT from .env via loadEnv
		const configFile = existsSync(join(appDir, "vite.config.js"))
			? join(appDir, "vite.config.js")
			: join(appDir, "vite.config.ts");
		const configContent = readFileSync(configFile, "utf-8");
		expect(configContent).toContain("devServerPlugin");
		expect(configContent).toContain("loadEnv");
		expect(configContent).toContain('"PORT"');

		// Start the dev server WITHOUT --port so it reads from .env
		let server: ChildProcess | undefined;

		try {
			server = spawn("npx", ["vite"], { cwd: appDir, stdio: "pipe" });

			let stdout = "";

			await new Promise<void>((resolvePromise, reject) => {
				const timeout = setTimeout(() => {
					reject(new Error("Vite dev server did not start within 30 seconds"));
				}, 30_000);

				if (server?.stdout) {
					server.stdout.on("data", (data: Buffer) => {
						stdout += data.toString();
						if (stdout.includes("Local")) {
							clearTimeout(timeout);
							resolvePromise();
						}
					});
				}

				if (server) {
					server.on("error", (err) => {
						clearTimeout(timeout);
						reject(err);
					});
				}
			});

			// Verify the server output shows the .env port, not the default 3000
			expect(stdout).toContain(String(configPort));

			// Verify the app is accessible on the configured port
			const response = await fetch(`http://localhost:${configPort}`);
			expect(response.ok).toBe(true);

			const html = await response.text();
			expect(html).toContain('<div id="root">');
		} finally {
			if (server) {
				server.kill();
				await new Promise<void>((resolvePromise) => {
					if (server) {
						server.on("close", resolvePromise);
					}
					setTimeout(resolvePromise, 3_000);
				});
			}
		}
	}, 60_000);
});
