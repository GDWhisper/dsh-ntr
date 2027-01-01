/**
 * Localized copy for assistant failures. Host failures carry a machine-readable
 * code plus an English detail; the browser prefers dedicated localized copy for
 * known codes and falls back to the raw detail for everything else.
 */
import type { AssistantBindingErrorCode, AssistantChannel } from '../protocol/assistant.ts'

type Label = (zh: string, en: string) => string

/** Localized copy for known assistant failure codes; undefined when no dedicated copy exists. */
export function assistantErrorCodeText(
  label: Label,
  code: AssistantBindingErrorCode | undefined,
  channel?: AssistantChannel,
): string | undefined {
  switch (code) {
    case 'unconfigured':
      return channel === 'acp'
        ? label('尚未配置可用的 ACP 智能体', 'No ACP agent is configured yet')
        : label('尚未选择助理使用的原生模型', 'No native model is selected for the assistant')
    case 'agent_unavailable':
      return label('助理使用的 ACP 智能体已不可用', 'The ACP agent configured for the assistant is unavailable')
    case 'agent_unsupported':
      return label(
        '豆包不支持助理所需的内置工具，请换一个 ACP 智能体',
        'Doubao cannot receive the assistant tools; pick another ACP agent',
      )
    case 'model_unavailable':
      return label('助理配置的模型不可用', 'The model configured for the assistant is unavailable')
    case 'effort_unavailable':
      return label('助理配置的推理等级不可用', 'The reasoning effort configured for the assistant is unavailable')
    case 'image_unsupported':
      return label('当前模型不支持图片输入', 'The current model does not accept images')
    default:
      return undefined
  }
}

/** Localized assistant error text with raw-detail fallback. */
export function assistantErrorText(
  label: Label,
  input: {
    code?: AssistantBindingErrorCode
    channel?: AssistantChannel
    message?: string
  },
): string | undefined {
  const mapped = assistantErrorCodeText(label, input.code, input.channel)
  if (mapped !== undefined) return mapped
  return input.message
}
