import { defineConfig } from '@playwright/test';
import { defaults, suites } from './tests/playwright/suites';

const suite = suites['kpi-tree.embed']();
export default defineConfig({ ...defaults, ...suite, use: { ...defaults.use, ...suite.use } });
