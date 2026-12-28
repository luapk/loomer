/**
 * Where checkout sends someone back to.
 *
 * Only a plain path on this site is accepted, so a crafted request can't use
 * checkout to bounce a paying customer to another site. Anything else falls
 * back to the billing page.
 */
export function safeReturnPath(value: string | null | undefined): string {
  if (!value || value.length > 200) return '/billing';
  if (!/^\/[A-Za-z0-9\-_/]*$/.test(value) || value.includes('//')) return '/billing';
  return value;
}
