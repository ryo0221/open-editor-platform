import type { JSONReport, JSONReportTest } from '@playwright/test/reporter';

export function testKey(project: string, file: string, title: string): string;
export function testEntries(report: JSONReport): { key: string; test: JSONReportTest }[];
type Statuses = Map<string, JSONReportTest['status']>;
export function testStatuses(report: JSONReport): Statuses;
export function runErrors(report: JSONReport): string[];
export function compareStatuses(
  branch: Statuses,
  base: Statuses,
): Record<'branchOnly' | 'both' | 'fixed' | 'notOnBase' | 'notOnBranch', string[]>;
