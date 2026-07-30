import { Type } from "@sinclair/typebox";

/**
 * Every error this service returns, in one shape.
 *
 * A single envelope means a client writes one error path instead of one per
 * endpoint. Declaring it as a route response schema also puts failure modes in
 * the generated OpenAPI document, which is where consumers actually look.
 */
export const ErrorResponse = Type.Object(
  {
    error: Type.Object({
      code: Type.String({
        description: "Stable machine-readable identifier, e.g. SESSION_NOT_FOUND.",
      }),
      message: Type.String({ description: "Human-readable explanation." }),
      requestId: Type.String({
        description: "Also returned as the x-request-id header. Quote it when reporting a problem.",
      }),
      details: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    }),
  },
  { $id: "ErrorResponse", title: "Error" },
);

/**
 * Response entries every route shares. Spread into a route's `response` map and
 * add the statuses specific to that route.
 */
export const commonErrorResponses = {
  400: ErrorResponse,
  500: ErrorResponse,
} as const;
