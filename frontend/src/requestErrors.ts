export function getApiErrorMessage(
  status: number,
  detail: string | null,
  operation: string,
): string {
  if (detail?.trim()) return detail;

  switch (status) {
    case 401:
      return "Your sign-in may have expired. Sign in again, then retry.";
    case 403:
      return `You do not have permission to ${operation}.`;
    case 404:
      return `The requested data for ${operation} was not found or is no longer available.`;
    case 413:
      return `The request for ${operation} is too large. Shorten it and try again.`;
    case 422:
      return `Some information for ${operation} is invalid. Review it and try again.`;
    case 429:
      return "Too many requests. If this is an AI request, you may have reached today's limit; otherwise wait briefly and try again.";
    case 502:
    case 503:
    case 504:
      return `The service needed to ${operation} is temporarily unavailable. Please try again shortly.`;
    default:
      return status >= 500
        ? `The server could not ${operation} right now. Please try again later.`
        : `Could not ${operation} (HTTP ${status}). Please try again.`;
  }
}

export function getNetworkErrorMessage(operation: string): string {
  return `Could not connect to the service to ${operation}. Check your internet connection and try again.`;
}

export async function readApiError(
  response: Response,
  operation: string,
): Promise<string> {
  let detail: string | null = null;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "detail" in body &&
      typeof body.detail === "string"
    ) {
      detail = body.detail;
    }
  } catch {
    // Non-JSON proxy and gateway errors are handled by their HTTP status below.
  }
  return getApiErrorMessage(response.status, detail, operation);
}
