// The provider cards Command Center gives Bash AI: Claude, OpenAI and Gemini, each pointed at Command Center's model
// route, which adds the company's key on the server. They are written into the ordinary provider list, so the model
// picker, the model profiles and the run work on them as on any provider. They hold no key: each request carries the
// person's Command Center token (commandCenterFetch).
import type { ProviderKind } from '../llm/providers';
import type { CommandCenterConnection } from './command-center';
import { REASONING_EFFORTS } from '../llm/catalogue';
import type { ReasoningEffort } from '../llm/catalogue';
import { DEFAULT_SETTINGS, providersStorage, settingsStorage } from './settings';
import type { ModelEntry, ProviderConfig, Settings } from './settings';
import type { ModelRef } from './types';

export const CC_PROVIDER_IDS = {
  claude: 'cc-claude',
  openai: 'cc-openai',
  gemini: 'cc-gemini',
} as const;

export type CommandCenterProvider = keyof typeof CC_PROVIDER_IDS;

/** Command Center's name for each provider's route. Grok makes images and videos only, so it has a route and no card. */
const SERVICES = { claude: 'anthropic', openai: 'openai', gemini: 'gemini', grok: 'xai' } as const;

const CARDS: Record<CommandCenterProvider, { kind: ProviderKind; name: string }> = {
  // Claude through Anthropic's Messages API.
  claude: { kind: 'anthropic', name: 'Claude' },
  // OpenAI through its Responses API.
  openai: { kind: 'openai', name: 'OpenAI' },
  // Gemini through Google's own API: it wants its thought signatures back with each tool call, which this kind keeps.
  gemini: { kind: 'gemini', name: 'Gemini' },
};

export function isCommandCenterProvider(providerId: string): boolean {
  return (Object.values(CC_PROVIDER_IDS) as string[]).includes(providerId);
}

/**
 * Command Center's model route for a provider, as the SDK's base URL. No `/v1`: the SDK adds the endpoint (`/messages`,
 * `/responses`, `/models/<name>:streamGenerateContent`) and Command Center adds the provider's own version.
 */
export function commandCenterBaseUrl(url: string, provider: keyof typeof SERVICES): string {
  return `${url}/api/ai-browser/llm/${SERVICES[provider]}`;
}

/**
 * The provider list for a connection: one card per provider Command Center offers, with its models. What a run learnt
 * about a model is kept while the card's address stays the same. Every other provider is removed: Bash AI's answers
 * come only from Command Center's keys. Null (signed out) leaves no provider at all.
 */
export function commandCenterProviders(
  connection: Pick<CommandCenterConnection, 'url' | 'models'> | null,
  previous: ProviderConfig[],
): ProviderConfig[] {
  if (!connection) return [];
  const out: ProviderConfig[] = [];
  for (const provider of Object.keys(CARDS) as CommandCenterProvider[]) {
    const names = connection.models.filter(m => m.provider === provider).map(m => m.name);
    if (!names.length) continue;
    const id = CC_PROVIDER_IDS[provider];
    const baseUrl = commandCenterBaseUrl(connection.url, provider);
    const old = previous.find(p => p.id === id && (p.baseUrl ?? '') === baseUrl);
    const models: ModelEntry[] = names.map(name => old?.models.find(m => m.name === name) ?? { name });
    out.push({ id, kind: CARDS[provider].kind, name: CARDS[provider].name, baseUrl, models });
  }
  return out;
}

/**
 * What a sync changes in the settings (Aaron 2026-12-02: "we will only use the one best model for everything as
 * default. hide other options for non developer staff members"):
 * - a person with no choice (`modelChoice` false: everyone but developers) always runs the company's model at the
 *   company's effort, whatever this browser held before;
 * - a person who may choose takes a NEW company default once, so a default Command Center moves reaches them, and a
 *   model they pick after that stays; a default that is gone falls back as before.
 */
export function defaultAfterSync(
  settings: Pick<Settings, 'defaultModel' | 'companyDefault'>,
  providers: ProviderConfig[],
  connection: Pick<CommandCenterConnection, 'defaultModel' | 'modelChoice' | 'defaultReasoning'> | null,
): Partial<Settings> {
  const has = (ref: ModelRef | null | undefined): ref is ModelRef =>
    !!ref && providers.some(p => p.id === ref.providerId && p.models.some(m => m.name === ref.model));
  const wanted = connection?.defaultModel;
  const named = wanted ? { providerId: CC_PROVIDER_IDS[wanted.provider], model: wanted.name } : null;
  const company = has(named) ? named : null;
  const first = providers[0]?.models[0] ? { providerId: providers[0].id, model: providers[0].models[0].name } : null;
  const effort = connection?.defaultReasoning as ReasoningEffort | undefined;
  const companyEffort = effort && REASONING_EFFORTS.includes(effort) ? effort : null;
  // The mark names the company's effort too, so a developer takes a new company effort once (medium → extra high on
  // 2026-12-02) as they take a new model.
  const mark = company
    ? { companyDefault: `${company.providerId}:${company.model}${companyEffort ? `@${companyEffort}` : ''}` }
    : {};
  if (connection?.modelChoice === false) {
    return {
      defaultModel: company ?? first,
      reasoning: companyEffort ?? DEFAULT_SETTINGS.reasoning,
      ...mark,
    };
  }
  if (company && settings.companyDefault !== mark.companyDefault) {
    return { defaultModel: company, ...(companyEffort ? { reasoning: companyEffort } : {}), ...mark };
  }
  if (has(settings.defaultModel)) return {};
  return { defaultModel: company ?? first };
}

/**
 * Writes the provider list for a connection and the default model that goes with it (`defaultAfterSync`).
 */
export async function syncCommandCenterProviders(
  connection: Pick<
    CommandCenterConnection,
    'url' | 'models' | 'defaultModel' | 'modelChoice' | 'defaultReasoning'
  > | null,
): Promise<void> {
  let next: ProviderConfig[] = [];
  await providersStorage.set(previous => (next = commandCenterProviders(connection, previous)));
  await settingsStorage.set(settings => ({ ...settings, ...defaultAfterSync(settings, next, connection) }));
}
