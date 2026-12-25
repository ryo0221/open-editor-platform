import { useEffect, useMemo, useState } from 'react';
import {
  aiDesignProposer,
  aiRequirementExtractor,
  designAiClient,
  designAiLabel,
  designAiName,
  designAiUnavailableText,
  type DesignAiClient,
  type DesignAiStatus,
} from './design-ai';
import { defaultExtractors, type RequirementExtractorOptions } from './design-requirement-panel';
import { defaultProposers, type DesignProposerOption } from './design-run-panel';

/**
 * The ways the design panels offer, with the Host's AI service as it answers now. The rule
 * ways stay first and are never replaced: when the service is missing or fails, its entry says
 * why and nothing else is used in its place (U4).
 */
export function designAiOptions(
  status: DesignAiStatus | undefined,
  client: DesignAiClient,
): { proposers: DesignProposerOption[]; extractors: RequirementExtractorOptions } {
  const rules = defaultProposers.filter((p) => p.id !== 'ai');
  const failing = async () => {
    throw Error('design-ai-unavailable');
  };
  if (!status?.available) {
    const why = status
      ? `AI: ${designAiUnavailableText(status)}`
      : 'AI: Host のサービスを確かめています。';
    return {
      proposers: [
        ...rules,
        { id: 'ai', label: 'AI', origin: 'ai-proposal', name: 'ai', unavailable: why },
      ],
      extractors: {
        ...defaultExtractors,
        ai: { label: 'AI', extract: failing, unavailable: why },
      },
    };
  }
  return {
    proposers: [
      ...rules,
      {
        id: 'ai',
        label: designAiLabel(status),
        origin: 'ai-proposal',
        name: designAiName(status),
        propose: aiDesignProposer(client),
      },
    ],
    extractors: {
      ...defaultExtractors,
      ai: { label: designAiLabel(status), extract: aiRequirementExtractor(client) },
    },
  };
}

/** The options above, with the service asked once when the design side is first shown. */
export function useDesignAiOptions() {
  const client = useMemo(() => designAiClient(), []);
  const [status, setStatus] = useState<DesignAiStatus>();
  useEffect(() => {
    const controller = new AbortController();
    void client.status(controller.signal).then((s) => {
      if (!controller.signal.aborted) setStatus(s);
    });
    return () => controller.abort();
  }, [client]);
  return useMemo(() => designAiOptions(status, client), [status, client]);
}
