import type { AudioDocument } from './audio/model';
import { assertAudioDocument } from './audio/commands';
import type { VideoContent } from './model';
import { record } from './validation-core';
import { assertVideoContent } from './validation';
import type { VideoContentV1 } from './v1/model';
import { assertVideoContentV1 } from './v1/validation';
import type { VideoContentV2 } from './v2/model';
import { assertVideoContentV2 } from './v2/validation';
import type { VideoContentV3 } from './v3/model';
import { assertVideoContentV3 } from './v3/validation';

import { resolveVideoV4, type VideoContentV4, type ResolveAnimationVersion } from './v4/migration';

export type FilmContent =
  | VideoContentV4
  | VideoContent
  | VideoContentV1
  | VideoContentV2
  | VideoContentV3
  | AudioDocument;
export type FilmReadResult =
  | { ok: true; content: FilmContent }
  | {
      ok: false;
      code: 'input-limit' | 'invalid-json' | 'unsupported-schema' | 'invalid-content';
      message: string;
    };

/** Read a native body without upgrading it or claiming Host authorization for any reference. */
export function readFilmJson(json: string, resolve?: ResolveAnimationVersion): FilmReadResult {
  if (typeof json !== 'string' || json.length > 8 * 1024 * 1024)
    return { ok: false, code: 'input-limit', message: 'Expected at most 8 Mi UTF-16 code units' };
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { ok: false, code: 'invalid-json', message: 'Invalid film JSON' };
  }
  try {
    const root = record(value);
    switch (root.schema) {
      case 'video-core-prototype-v0':
        assertVideoContent(value);
        break;
      case 'video-core-prototype-v1':
        assertVideoContentV1(value);
        break;
      case 'video-core-prototype-v2':
        assertVideoContentV2(value);
        break;
      case 'video-core-prototype-v3':
        assertVideoContentV3(value);
        break;
      case 'video-core-prototype-v4': {
        const body = value as VideoContentV4;
        resolveVideoV4(body, resolve);
        return { ok: true, content: body };
      }
      case 1:
        if (root.kind !== 'audio')
          return { ok: false, code: 'unsupported-schema', message: 'Expected Audio kind' };
        assertAudioDocument(value);
        break;
      default:
        return { ok: false, code: 'unsupported-schema', message: 'Unsupported film schema' };
    }
    return { ok: true, content: value };
  } catch (error) {
    return {
      ok: false,
      code: 'invalid-content',
      message: error instanceof Error ? error.message : 'Invalid film content',
    };
  }
}
