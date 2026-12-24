import type { ReactNode } from 'react';

/**
 * Theme root for SurveyJS UI rendered outside a <Survey> (SurveyActionBar and
 * the like). A <Survey> root carries `sd-theme-root sjs-theme-overrides` itself;
 * standalone widgets need the same pair, or they skip the Tailwind adapter
 * (src/styles/surveyjs-tailwind-adapter.css) and render with stock SurveyJS
 * tokens: SurveyJS's own focus colour and fonts instead of the instance's
 * branding.
 */
export function SurveyThemeScope({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`sd-theme-root sjs-theme-overrides ${className}`}>{children}</div>;
}
