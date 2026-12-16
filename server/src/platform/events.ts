/**
 * In-process, versioned domain events. A module announces that something happened; other modules may
 * react without the publisher knowing they exist. Handlers run synchronously after the publisher's
 * transaction has committed; a failing handler never affects the publisher.
 */
export interface DomainEvents {
  /** A CDD revision received its final approval. */
  'cdd.approved.v1': { orgId: string; customerId: string; revisionId: string };
  /** A Compliance Officer recorded a sanctions-screening decision on a hit of a screening linked to a CDD customer. */
  /** A CDD revision was rejected (final). Its documents are archived like an approval's. */
  'cdd.rejected.v1': { orgId: string; customerId: string; revisionId: string };
  'screening.decided.v1': { orgId: string; customerId: string; decision: 'TRUE_MATCH' | 'FALSE_MATCH' | 'RUN' };
}

type Handler<K extends keyof DomainEvents> = (payload: DomainEvents[K]) => void;

export class EventBus {
  private handlers = new Map<string, Handler<any>[]>();

  on<K extends keyof DomainEvents>(type: K, handler: Handler<K>): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }

  emit<K extends keyof DomainEvents>(type: K, payload: DomainEvents[K]): void {
    for (const h of this.handlers.get(type) ?? []) {
      try {
        h(payload);
      } catch (e: any) {
        // Message only: payloads and stack traces stay out of the log.
        console.error(`[events] handler for ${type} failed: ${e?.message ?? e}`);
      }
    }
  }
}
