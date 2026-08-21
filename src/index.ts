import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";
import { GitHubHandler } from "./github-handler";

type Props = {
	login: string;
	name: string;
	email: string;
	accessToken: string;
};

type UniScribeEnv = Env & {
	UNISCRIBE_API_KEY: string;
};

type UniScribeEnvelope = {
	success?: boolean;
	data?: unknown;
	error?: {
		code?: string;
		message?: string;
	};
};

const ALLOWED_USERNAMES = new Set(["vorticmateja"]);
const UNISCRIBE_BASE_URL = "https://api.uniscribe.co/api/v1";

function asToolText(value: unknown) {
	return {
		content: [
			{
				text: JSON.stringify(value, null, 2),
				type: "text" as const,
			},
		],
	};
}

export class MyMCP extends McpAgent<
	UniScribeEnv,
	Record<string, never>,
	Props
> {
	server = new McpServer({
		name: "UniScribe zapisnici",
		version: "1.0.0",
	});

	private async getFromUniScribe(
		path: string,
		params?: URLSearchParams,
	): Promise<unknown> {
		const apiKey = this.env.UNISCRIBE_API_KEY?.trim();

		if (!apiKey) {
			throw new Error(
				"UniScribe API ključ nije podešen u Cloudflare Secrets.",
			);
		}

		const url = new URL(`${UNISCRIBE_BASE_URL}${path}`);

		if (params) {
			url.search = params.toString();
		}

		const response = await fetch(url, {
			headers: {
				Accept: "application/json",
				"X-API-Key": apiKey,
			},
			signal: AbortSignal.timeout(30_000),
		});

		if (!response.ok) {
			throw new Error(
				`UniScribe API je vratio HTTP ${response.status}.`,
			);
		}

		const payload = (await response.json()) as UniScribeEnvelope;

		if (payload.success === false) {
			const code = payload.error?.code
				? ` (${payload.error.code})`
				: "";

			throw new Error(
				`UniScribe API greška${code}: ${
					payload.error?.message ?? "nepoznata greška"
				}`,
			);
		}

		return payload.data ?? payload;
	}

	async init() {
		if (!this.props || !ALLOWED_USERNAMES.has(this.props.login)) {
			this.server.tool(
				"access_denied",
				"Objašnjava da prijavljeni GitHub korisnik nema pristup UniScribe podacima.",
				{},
				async () =>
					asToolText({
						error:
							"Pristup nije dozvoljen za ovaj GitHub nalog.",
					}),
			);

			return;
		}

		this.server.tool(
			"list_transcriptions",
			"Pronalazi UniScribe transkripcije, od najnovijih. Koristi za pronalaženje današnjeg ili poslednjeg sastanka.",
			{
				cursor: z
					.union([z.string(), z.number()])
					.optional(),
				limit: z
					.number()
					.int()
					.min(1)
					.max(20)
					.default(10),
			},
			async ({ cursor, limit }) => {
				try {
					const params = new URLSearchParams({
						limit: String(limit),
					});

					if (cursor !== undefined) {
						params.set("cursor", String(cursor));
					}

					return asToolText(
						await this.getFromUniScribe(
							"/transcriptions",
							params,
						),
					);
				} catch (error) {
					return {
						...asToolText({
							error:
								error instanceof Error
									? error.message
									: "Nepoznata greška.",
						}),
						isError: true,
					};
				}
			},
		);

		this.server.tool(
			"get_transcription",
			"Preuzima kompletan UniScribe transkript, sažetak, outline i segmente za jednu transkripciju.",
			{
				id: z
					.string()
					.min(1)
					.describe("ID UniScribe transkripcije"),
			},
			async ({ id }) => {
				try {
					return asToolText(
						await this.getFromUniScribe(
							`/transcriptions/${encodeURIComponent(id)}`,
						),
					);
				} catch (error) {
					return {
						...asToolText({
							error:
								error instanceof Error
									? error.message
									: "Nepoznata greška.",
						}),
						isError: true,
					};
				}
			},
		);

		this.server.tool(
			"get_transcription_status",
			"Proverava da li je UniScribe transkripcija završena, još se obrađuje ili je neuspešna.",
			{
				id: z
					.string()
					.min(1)
					.describe("ID UniScribe transkripcije"),
			},
			async ({ id }) => {
				try {
					return asToolText(
						await this.getFromUniScribe(
							`/transcriptions/${encodeURIComponent(id)}/status`,
						),
					);
				} catch (error) {
					return {
						...asToolText({
							error:
								error instanceof Error
									? error.message
									: "Nepoznata greška.",
						}),
						isError: true,
					};
				}
			},
		);
	}
}

export default new OAuthProvider({
	apiHandler: MyMCP.serve("/mcp"),
	apiRoute: "/mcp",
	authorizeEndpoint: "/authorize",
	clientRegistrationEndpoint: "/register",
	defaultHandler: GitHubHandler as any,
	tokenEndpoint: "/token",
});
