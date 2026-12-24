import { defineConfig } from '@playwright/test';
import { defaults, suites } from './tests/playwright/suites';

const suite = suites['research.embed']();
export default defineConfig({ ...defaults, ...suite, use: { ...defaults.use, ...suite.use } });
