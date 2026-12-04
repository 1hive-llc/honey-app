// All copy and optional actions come from the route templates.
export function emptyState(title, description, action = '') {
  return `<div class="surface-empty"><svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m12 2 8.5 5v10L12 22l-8.5-5V7Z"/></svg><h3>${title}</h3><p>${description}</p>${action}</div>`;
}
