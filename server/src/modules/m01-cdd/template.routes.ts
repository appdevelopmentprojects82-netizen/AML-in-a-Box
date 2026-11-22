import { Router } from 'express';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { HttpError, conflict, currentUser, int, notFound, oneOf, str } from '../../platform/http.ts';
import type { AuthUser, Deps } from '../../platform/http.ts';
import { compatibilityErrors, diffDefinitions, normalizeDefinition, validateAnswers } from './template.ts';
import type { TemplateDefinition } from './template.ts';

export const CUSTOMER_TYPES = ['INDIVIDUAL', 'COMPANY'] as const;

export function latestVersion(db: Db, templateId: string) {
  return one(db, 'SELECT * FROM cdd_template_versions WHERE template_id = ? ORDER BY version DESC LIMIT 1', templateId);
}

export function createTemplate(db: Db, actor: AuthUser, orgId: string, customerType: string, name: string, definition: TemplateDefinition): string {
  if (one(db, 'SELECT 1 AS x FROM cdd_templates WHERE org_id = ? AND customer_type = ?', orgId, customerType)) {
    throw conflict('TEMPLATE_EXISTS', `This organization already has a ${customerType} template; edit it and publish a new version`);
  }
  const id = newId();
  const t = now();
  run(db, 'INSERT INTO cdd_templates (id, org_id, customer_type, name, draft_definition, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, orgId, customerType, name, JSON.stringify(definition), t, t);
  audit(db, { orgId, actor, category: 'CONFIG', action: 'TEMPLATE_CREATED', objectType: 'CDD_TEMPLATE', objectId: id, details: { customerType, name } });
  return id;
}

/** Publishes the current draft as a new immutable version. Existing CDD revisions stay on the version they were captured with. */
export function publishTemplate(db: Db, actor: AuthUser, templateId: string): number {
  const t = one(db, 'SELECT * FROM cdd_templates WHERE id = ?', templateId);
  const { definition, errors } = normalizeDefinition(JSON.parse(t.draft_definition));
  if (definition.sections.length === 0) errors.push('Add at least one section before publishing');
  const prev = latestVersion(db, templateId);
  const prevDef: TemplateDefinition | null = prev ? JSON.parse(prev.definition) : null;
  if (prevDef) {
    errors.push(...compatibilityErrors(prevDef, definition));
    if (JSON.stringify(prevDef) === JSON.stringify(definition)) throw conflict('NO_CHANGES', 'The draft is identical to the published version');
  }
  if (errors.length) throw new HttpError(422, 'TEMPLATE_INVALID', 'The template has errors and cannot be published', errors);
  const version = (prev?.version ?? 0) + 1;
  const id = newId();
  run(db, 'INSERT INTO cdd_template_versions (id, template_id, org_id, version, definition, published_by, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, templateId, t.org_id, version, JSON.stringify(definition), actor.id, now());
  audit(db, { orgId: t.org_id, actor, category: 'CONFIG', action: 'TEMPLATE_PUBLISHED', objectType: 'CDD_TEMPLATE', objectId: templateId,
    details: { version, templateVersionId: id, changes: diffDefinitions(prevDef, definition) } });
  return version;
}

/** Master Configurer side of M01: the versioned form builder. Touches configuration only, never CDD records. */
export function masterTemplateRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router({ mergeParams: true });

  const template = (orgId: string, id: string) => {
    const t = one(db, 'SELECT * FROM cdd_templates WHERE id = ? AND org_id = ?', id, orgId);
    if (!t) throw notFound();
    return t;
  };
  const versions = (templateId: string) =>
    all(db, `SELECT v.version, v.published_at, u.display_name FROM cdd_template_versions v JOIN users u ON u.id = v.published_by
             WHERE v.template_id = ? ORDER BY v.version DESC`, templateId)
      .map((v) => ({ version: v.version, publishedAt: v.published_at, publishedBy: v.display_name }));
  const dto = (t: any) => {
    const latest = latestVersion(db, t.id);
    return {
      id: t.id, customerType: t.customer_type, name: t.name, draftRev: t.draft_rev, updatedAt: t.updated_at,
      draftDefinition: JSON.parse(t.draft_definition),
      activeVersion: latest?.version ?? null,
      hasUnpublishedChanges: !latest || latest.definition !== t.draft_definition,
      versions: versions(t.id),
    };
  };

  r.get('/', (req: any, res) => {
    if (!one(db, 'SELECT 1 AS x FROM organizations WHERE id = ?', req.params.orgId)) throw notFound();
    res.json(all(db, 'SELECT * FROM cdd_templates WHERE org_id = ? ORDER BY customer_type', req.params.orgId).map(dto));
  });

  r.post('/', (req: any, res) => {
    if (!one(db, 'SELECT 1 AS x FROM organizations WHERE id = ?', req.params.orgId)) throw notFound();
    const customerType = oneOf(req.body?.customerType, CUSTOMER_TYPES, 'customerType');
    const name = str(req.body?.name, 'name', { max: 120 });
    const id = tx(db, () => createTemplate(db, currentUser(res), req.params.orgId, customerType, name, { sections: [], documentCategories: [] }));
    res.status(201).json(dto(template(req.params.orgId, id)));
  });

  r.get('/:templateId', (req: any, res) => res.json(dto(template(req.params.orgId, req.params.templateId))));

  r.get('/:templateId/versions/:version', (req: any, res) => {
    const t = template(req.params.orgId, req.params.templateId);
    const v = one(db, 'SELECT * FROM cdd_template_versions WHERE template_id = ? AND version = ?', t.id, int(req.params.version, 'version', 1, 100000));
    if (!v) throw notFound();
    res.json({ version: v.version, publishedAt: v.published_at, definition: JSON.parse(v.definition) });
  });

  r.put('/:templateId/draft', (req: any, res) => {
    const actor = currentUser(res);
    const t = template(req.params.orgId, req.params.templateId);
    if (req.body?.expectedDraftRev !== t.draft_rev) throw conflict('STALE_DRAFT', 'This template was changed elsewhere. Reload and try again.');
    const { definition, errors } = normalizeDefinition(req.body?.definition);
    if (errors.length) throw new HttpError(422, 'TEMPLATE_INVALID', 'The template has errors', errors);
    const name = req.body?.name !== undefined ? str(req.body.name, 'name', { max: 120 }) : t.name;
    tx(db, () => {
      run(db, 'UPDATE cdd_templates SET draft_definition = ?, name = ?, draft_rev = draft_rev + 1, updated_at = ? WHERE id = ?',
        JSON.stringify(definition), name, now(), t.id);
      audit(db, { orgId: t.org_id, actor, category: 'CONFIG', action: 'TEMPLATE_DRAFT_SAVED', objectType: 'CDD_TEMPLATE', objectId: t.id,
        details: { changes: diffDefinitions(JSON.parse(t.draft_definition), definition) } });
    });
    res.json(dto(template(req.params.orgId, t.id)));
  });

  // Dry-run of submit validation against the DRAFT definition with test answers. Persists nothing.
  r.post('/:templateId/preview-validate', (req: any, res) => {
    const t = template(req.params.orgId, req.params.templateId);
    const { definition, errors } = normalizeDefinition(JSON.parse(t.draft_definition));
    if (errors.length) throw new HttpError(422, 'TEMPLATE_INVALID', 'Save a valid draft first', errors);
    res.json({ errors: validateAnswers(definition, req.body?.answers ?? {}, 'submit').errors });
  });

  r.post('/:templateId/publish', (req: any, res) => {
    const t = template(req.params.orgId, req.params.templateId);
    if (req.body?.expectedDraftRev !== t.draft_rev) throw conflict('STALE_DRAFT', 'This template was changed elsewhere. Reload and try again.');
    tx(db, () => publishTemplate(db, currentUser(res), t.id));
    res.json(dto(template(req.params.orgId, t.id)));
  });

  return r;
}
