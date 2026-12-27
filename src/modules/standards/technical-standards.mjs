import path from 'node:path';
import { compileDevelopmentDocument, humanDocumentFromSkill } from '../skills/index.mjs';
import { GENERATED_MARKER, PACKAGE_ROOT } from '../../constants.mjs';
import { readJson } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { selectedSkillDirectories } from '../../catalogs/index.mjs';
import { adapterSkillSuffix, computeRevisionTag, skillAdapterContent, stableJson, unique } from '../../shared/index.mjs';
import { assertSkillQuality } from './skill-quality.mjs';
import { canonicalPath } from '../governance/index.mjs';

const REGISTRY_PATH = 'assets/registries/technical-standard-registry.json';
const STANDARD_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const ECOSYSTEM = /^[a-z0-9][a-z0-9._-]*$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function asSortedStrings(values) {
  return [...new Set((values ?? []).filter((value) => typeof value === 'string' && value.length > 0))].sort((left, right) => left.localeCompare(right));
}

function sourceSnapshot(source) {
  return {
    id: source.id,
    kind: source.kind,
    title: source.title,
    ...(source.url ? { url: source.url } : {}),
    retrievedAt: source.retrievedAt,
  };
}

const UNIVERSAL_IMPLEMENTATION_EXAMPLES = {
  'proportionate-design': {
    typescript: {
      language: 'typescript',
      correct: `async function renameMember(members: MemberRepository, input: RenameMember) {
  const name = input.name.trim();
  if (!name) throw new Error('A member name is required');
  return members.rename(input.id, name); // policy uses a real persistence boundary
}`,
      incorrect: `interface MemberMarker {} // no behavior or consumer contract
class UniversalMemberPluginFactory {
  // Hypothetical backends add layers to a single local operation.
  create(kind: string) { return new MemberPlugin(new MemberFacade()); }
}`,
    },
    python: {
      language: 'python',
      correct: `def rename_member(members: MemberRepository, member_id: str, raw_name: str) -> Member:
    name = raw_name.strip()
    if not name:
        raise ValueError("member name is required")
    return members.rename(member_id, name)`,
      incorrect: `class AbstractUniversalPluginFactory:
    def build_adapter(self, backend_kind: str):
        return MemberFacadeProxy(PluginRegistry.resolve(backend_kind))`,
    },
    go: {
      language: 'go',
      correct: `func RenameMember(ctx context.Context, store MemberStore, id, rawName string) error {
\tname := strings.TrimSpace(rawName)
\tif name == "" {
\t\treturn errors.New("member name is required")
\t}
\treturn store.Rename(ctx, id, name)
}`,
      incorrect: `type UniversalStrategyFactory interface {
\tBuildAdapter(kind string) MemberPipelineProxy
}`,
    },
    rust: {
      language: 'rust',
      correct: `pub fn rename_member(store: &mut impl MemberStore, id: &str, raw_name: &str) -> Result<Member, DomainError> {
    let name = raw_name.trim();
    if name.is_empty() {
        return Err(DomainError::EmptyName);
    }
    store.rename(id, name)
}`,
      incorrect: `pub trait UniversalBackendFactory {
    fn create_proxy(&self, kind: &str) -> Box<dyn MemberPluginFacade>;
}`,
    },
    java: {
      language: 'java',
      correct: `public Member renameMember(MemberRepository members, String id, String rawName) {
  String name = rawName == null ? "" : rawName.trim();
  if (name.isEmpty()) throw new IllegalArgumentException("member name is required");
  return members.rename(id, name);
}`,
      incorrect: `public interface UniversalAdapterFactory {
  MemberPipelineProxy createForBackend(String backendKind);
}`,
    },
    csharp: {
      language: 'csharp',
      correct: `public Task<Member> RenameMemberAsync(IMemberStore store, string id, string rawName, CancellationToken ct)
{
    var name = rawName.Trim();
    if (string.IsNullOrEmpty(name)) throw new ArgumentException("A member name is required", nameof(rawName));
    return store.RenameAsync(id, name, ct);
}`,
      incorrect: `public interface IUniversalAdapterFactory
{
    IMemberFacade CreatePluginProxy(string backendKind);
}`,
    },
    cpp: {
      language: 'cpp',
      correct: `bool rename_member(MemberStore& store, std::string_view id, std::string_view raw_name) {
  if (raw_name.empty()) return false;
  return store.rename(id, raw_name); // direct call over real storage boundary
}`,
      incorrect: `class UniversalMemberPluginFactory {
 public:
  std::unique_ptr<IMemberPlugin> create(std::string_view kind); // speculative factory for one caller
};`,
    },
  },
  'module-boundaries': {
    typescript: {
      language: 'typescript',
      correct: `// application/member-service.ts: depend on a public boundary.
import { MemberRepository } from '@sample/members';
export function rename(repo: MemberRepository, id: string, name: string) {
  return repo.rename(id, name);
}`,
      incorrect: `// A UI consumer bypasses the application boundary and owns SQL policy.
import { connection } from '@sample/members/internal/database';
export function onRename(id: string, name: string) {
  return connection.query('update members set name = ? where id = ?', [name, id]);
}`,
    },
    python: {
      language: 'python',
      correct: `# app/services/member_service.py depends on a public repository protocol.
from app.members import MemberRepository

def rename(repo: MemberRepository, member_id: str, name: str) -> None:
    repo.rename(member_id, name)`,
      incorrect: `# Route handler reaches directly into private DB internals and runs raw SQL.
from app.members._internal.db import raw_connection

def on_rename(member_id: str, name: str) -> None:
    raw_connection.execute("update members set name = %s where id = %s", (name, member_id))`,
    },
    go: {
      language: 'go',
      correct: `// internal/app/member_service.go calls the exported package contract.
import "example.org/app/internal/members"

func Rename(repo members.Repository, id, name string) error {
\treturn repo.Rename(id, name)
}`,
      incorrect: `// HTTP handler bypasses service policy and issues raw SQL directly.
func HandleRename(db *sql.DB, id, name string) error {
\t_, err := db.Exec("UPDATE members SET name = $1 WHERE id = $2", name, id)
\treturn err
}`,
    },
    rust: {
      language: 'rust',
      correct: `// Service module accepts a trait or public crate boundary.
use crate::members::MemberRepository;

pub fn rename(repo: &mut impl MemberRepository, id: &str, name: &str) -> Result<(), RepoError> {
    repo.rename(id, name)
}`,
      incorrect: `// CLI handler bypasses module privacy and mutates internal storage directly.
pub fn handle_rename(conn: &mut crate::members::internal_db::Conn, id: &str, name: &str) {
    let _ = conn.execute_raw("UPDATE members SET name = ?1 WHERE id = ?2", (name, id));
}`,
    },
    java: {
      language: 'java',
      correct: `// Depend on the exported service/repository interface rather than internal mappers.
public final class MemberService {
  private final MemberRepository members;
  public void rename(String id, String name) { members.rename(id, name); }
}`,
      incorrect: `// Controller directly opens an internal connection and runs ad-hoc SQL.
public void onRename(DataSource ds, String id, String name) throws SQLException {
  try (var st = ds.getConnection().prepareStatement("UPDATE members SET name = ?")) { st.executeUpdate(); }
}`,
    },
    csharp: {
      language: 'csharp',
      correct: `public sealed class MemberService(IMemberRepository members)
{
    public Task RenameAsync(string id, string name, CancellationToken ct) => members.RenameAsync(id, name, ct);
}`,
      incorrect: `public async Task OnRename(SqlConnection conn, string id, string name)
{
    await using var cmd = new SqlCommand("UPDATE members SET name = @name", conn);
    await cmd.ExecuteNonQueryAsync();
}`,
    },
    cpp: {
      language: 'cpp',
      correct: `#include "shared/protocol_constants.hpp"
#include "modules/members/member_repository.hpp"

bool rename_member(MemberRepository& repo, std::string_view id, std::string_view name) {
  return repo.rename(id, name);
}`,
      incorrect: `#include "modules/members/internal/sqlite_handle.hpp" // bypasses public module header

bool on_rename(SqliteHandle& db, std::string_view id, std::string_view name) {
  return db.exec_raw("UPDATE members SET name = ?", id, name);
}`,
    },
  },
  'component-reuse': {
    typescript: {
      language: 'typescript',
      correct: `type SaveResult = { status: 'saved' } | { status: 'rejected'; reason: string };
async function onSave(editor: MemberEditor, save: (value: MemberInput) => Promise<SaveResult>) {
  const result = await save(editor.value);
  editor.show(result); // one consumer renders the effective outcome
}`,
      incorrect: `async function onSave(editor: any) {
  await database.write(editor.fields); // duplicated business policy and persistence
  globalState.saved = true;
  editor.show('Saved'); // an empty or rejected result becomes success
}`,
    },
    python: {
      language: 'python',
      correct: `def on_save(editor: MemberEditor, save: Callable[[MemberInput], SaveResult]) -> None:
    result = save(editor.read())
    editor.render(result)  # one handler renders the real typed result`,
      incorrect: `def on_save(editor: dict) -> None:
    db.write(editor)  # duplicated validation and persistence
    global_cache["saved"] = True
    editor["status"] = "saved"  # masks failures as success`,
    },
    go: {
      language: 'go',
      correct: `func OnSave(ctx context.Context, editor Editor, save func(context.Context, MemberInput) (SaveResult, error)) error {
\tresult, err := save(ctx, editor.Input())
\tif err != nil {
\t\treturn err
\t}
\treturn editor.Render(result)
}`,
      incorrect: `func OnSave(editor map[string]any) {
\t_ = db.Write(editor) // ignores errors and duplicates persistence policy
\tglobalSaved = true
\teditor["status"] = "saved"
}`,
    },
    rust: {
      language: 'rust',
      correct: `pub fn on_save(editor: &mut impl MemberEditor, save: impl FnOnce(MemberInput) -> Result<SaveResult, SaveError>) {
    match save(editor.input()) {
        Ok(result) => editor.render_saved(&result),
        Err(err) => editor.render_error(&err),
    }
}`,
      incorrect: `pub fn on_save(editor: &mut MemberForm) {
    let _ = global_db_write(editor); // discards Result and mutates globals
    editor.status = "saved".into();
}`,
    },
    java: {
      language: 'java',
      correct: `public void onSave(MemberEditor editor, MemberSaver saver) {
  SaveResult result = saver.save(editor.readInput());
  editor.showResult(result);
}`,
      incorrect: `public void onSave(Map<String, Object> editor) {
  database.writeUnchecked(editor); // duplicated persistence and hidden failures
  GlobalFlags.saved = true;
  editor.put("status", "Saved");
}`,
    },
    csharp: {
      language: 'csharp',
      correct: `public async Task OnSaveAsync(IMemberEditor editor, IMemberSaver saver, CancellationToken ct)
{
    var result = await saver.SaveAsync(editor.ReadInput(), ct);
    editor.ShowResult(result);
}`,
      incorrect: `public async void OnSave(dynamic editor)
{
    await Database.WriteAsync(editor); // async void hides errors and duplicates policy
    GlobalState.Saved = true;
}`,
    },
    cpp: {
      language: 'cpp',
      correct: `SaveOutcome on_save(const MemberInput& input, MemberSaver& saver) {
  if (input.name.empty()) return SaveOutcome::invalid();
  return saver.save(input); // explicit outcome without mutating caller input
}`,
      incorrect: `void on_save(MemberInput& input) {
  global_db_write(input); // duplicates policy and mutates input state silently
  input.status = "saved";
}`,
    },
  },
};

const IMPLEMENTATION_EXAMPLES = {
  'dotnet-development': {
    language: 'csharp',
    correct: `public async Task<SaveResult> SaveAsync(MemberInput input, CancellationToken cancellationToken)
{
    await using var connection = await store.OpenAsync(cancellationToken);
    return await store.SaveAsync(connection, input, cancellationToken);
}`,
    incorrect: `public void Save(MemberInput input)
{
    var connection = store.OpenAsync(CancellationToken.None).Result;
    _ = store.SaveAsync(connection, input, CancellationToken.None);
    view.Status = "Saved"; // no awaited outcome or resource owner
}`,
  },
  'react-component-purity': {
    language: 'tsx',
    correct: `export function MemberSummary({ member }: { member: { id: string; name: string } }) {
  const displayName = member.name.trim() || 'Unnamed member';
  return <section data-member-id={member.id}>{displayName}</section>;
}`,
    incorrect: `export function MemberSummary({ member, cache }: { member: { id: string; name: string }; cache: Record<string, string> }) {
  cache[member.id] = member.name; // mutating external inputs during render breaks purity
  fetch(\`/api/members/\${member.id}/seen\`, { method: 'POST' }); // side effect during render
  return <section>{member.name}</section>;
}`,
  },
  'express-http-boundaries': {
    language: 'typescript',
    correct: `app.post('/items', async (req, res, next) => {
  try {
    const input = parseCreateItem(req.body);
    const created = await itemService.create(input);
    res.status(201).json(created);
  } catch (error) {
    next(error); // forward to centralized error middleware
  }
});`,
    incorrect: `app.post('/items', async (req, res) => {
  const row = await db.query(\`INSERT INTO items VALUES ('\${req.body.name}')\`);
  res.json(row); // unvalidated input, inline SQL, and unhandled rejection
});`,
  },
  'nextjs-app-router-boundaries': {
    language: 'tsx',
    correct: `// Server Component loads authorized data and passes serializable props to Client UI.
import { ItemEditorClient } from './item-editor-client';

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const item = await loadAuthorizedItem(id);
  return <ItemEditorClient item={{ id: item.id, name: item.name }} />;
}`,
    incorrect: `'use client'; // marking the entire route subtree client leaks data fetching to the browser
import { db } from '@/server/db';
export default function ItemPage({ id }: { id: string }) {
  return <div>{String(db)}</div>;
}`,
  },
  'python-fastapi-contracts': {
    language: 'python',
    correct: `class CreateItemRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)

@router.post("/items", response_model=ItemResponse, status_code=201)
def create_item(payload: CreateItemRequest, service: ItemService = Depends(get_item_service)) -> ItemResponse:
    return service.create(payload)`,
    incorrect: `@router.post("/items")
def create_item(payload: dict, db: Session = Depends(get_db)):
    return db.execute(text(f"INSERT INTO items VALUES ('{payload['name']}')"))`,
  },
  'go-http-service-boundaries': {
    language: 'go',
    correct: `func (h *Handler) CreateItem(c *gin.Context) {
\tvar req CreateItemRequest
\tif err := c.ShouldBindJSON(&req); err != nil {
\t\tc.JSON(http.StatusBadRequest, ErrorBody{Code: "invalid_request"})
\t\treturn
\t}
\titem, err := h.service.Create(c.Request.Context(), req)
\tif err != nil {
\t\twriteDomainError(c, err)
\t\treturn
\t}
\tc.JSON(http.StatusCreated, item)
}`,
    incorrect: `func CreateItem(c *gin.Context) {
\tvar body map[string]any
\t_ = c.BindJSON(&body) // ignores bind error, drops context.Context, embeds DB call
\t_ = globalDB.Exec("INSERT INTO items VALUES (?)", body["name"])
}`,
  },
  'rust-error-and-ownership-boundaries': {
    language: 'rust',
    correct: `#[derive(Deserialize)]
pub struct CreateItemInput {
    pub name: String,
}

pub fn create_item(store: &mut impl ItemStore, input: CreateItemInput) -> Result<Item, ServiceError> {
    let trimmed = input.name.trim();
    if trimmed.is_empty() {
        return Err(ServiceError::InvalidName);
    }
    store.insert(trimmed).map_err(ServiceError::Storage)
}`,
    incorrect: `pub fn create_item(raw: &str) -> Item {
    let parsed: serde_json::Value = serde_json::from_str(raw).unwrap(); // panics on malformed input
    GLOBAL_ITEMS.lock().unwrap().push(parsed["name"].as_str().unwrap().to_string());
    todo!()
}`,
  },
  'spring-http-contracts': {
    language: 'java',
    correct: `public record CreateItemRequest(@NotBlank String name) {}

@PostMapping("/items")
ItemResponse create(@Valid @RequestBody CreateItemRequest input) {
  return itemService.create(input);
}`,
    incorrect: `@PostMapping("/items")
Object create(@RequestBody Map<String, Object> input) {
  // Transport parsing, authorization, and persistence are mixed here.
  return mapper.insert(input);
}`,
  },
  'spring-service-transactions': {
    language: 'java',
    correct: `@Transactional
public Item changeState(ChangeItem command) {
  Item current = repository.require(command.id());
  policy.check(command.actor(), current);
  return repository.save(current.changeTo(command.targetState()));
}`,
    incorrect: `public Item changeState(ChangeItem command) {
  repository.updateState(command.id(), command.targetState());
  remoteAuditClient.send(command); // partial success can escape
  return repository.find(command.id());
}`,
  },
  'mybatis-persistence-boundaries': {
    language: 'java',
    correct: `public interface ItemMapper {
  Optional<ItemRow> findById(@Param("id") long id);
  int updateState(@Param("id") long id,
                  @Param("expected") String expected,
                  @Param("next") String next);
}`,
    incorrect: `public interface ItemMapper {
  // Raw maps hide required fields and optimistic-concurrency semantics.
  Map<String, Object> find(Map<String, Object> everything);
  void update(Map<String, Object> everything);
}`,
  },
  'vue-component-composition': {
    language: 'vue',
    correct: `<script setup lang="ts">
const props = defineProps<{ itemId: string }>()
const emit = defineEmits<{ saved: [id: string] }>()
const { state, save } = useItemEditor(() => props.itemId)
</script>`,
    incorrect: `<script setup>
// Global state, request ownership, and presentation are coupled.
window.currentItem = props.item
fetch('/items').then(r => r.json()).then(v => window.currentItem = v)
</script>`,
  },
  'vue-api-client-contracts': {
    language: 'typescript',
    correct: `export interface CreateItemInput { name: string }
export interface ItemDto { id: string; name: string }

export const createItem = (input: CreateItemInput, signal?: AbortSignal) =>
  http.post<ItemDto>('/items', input, { signal })`,
    incorrect: `export const createItem = (data: any) =>
  fetch('/items', { method: 'POST', body: JSON.stringify(data) })
    .then(response => response.json())`,
  },
  'pinia-state-routing': {
    language: 'typescript',
    correct: `export const useItemStore = defineStore('items', () => {
  const byId = ref<Record<string, ItemDto>>({})
  async function load(id: string) { byId.value[id] = await getItem(id) }
  return { byId, load }
})`,
    incorrect: `export const useItemStore = defineStore('items', {
  state: () => ({ route: router.currentRoute, dom: document.body }),
  actions: { go(id: string) { location.href = '/items/' + id } }
})`,
  },
  'taro-react-native-target-boundaries': {
    language: 'typescript',
    correct: `export interface DevicePort { readToken(): Promise<string | null> }

export function createDevicePort(platform: Platform): DevicePort {
  return platform === 'rn' ? new ReactNativeDevicePort() : new TaroDevicePort()
}`,
    incorrect: `export async function readToken() {
  // One implementation assumes every target exposes the same native global.
  return NativeModules.Device.token || Taro.getStorageSync('token')
}`,
  },
  'mantine-ui-composition': {
    language: 'tsx',
    correct: `export function MemberForm({ onSubmit }: { onSubmit: (values: MemberValues) => Promise<void> }) {
  const form = useForm<MemberValues>({ initialValues: { name: '' }, validate: { name: (v) => (v.trim() ? null : 'Required') } });
  return <form onSubmit={form.onSubmit(onSubmit)}><TextInput {...form.getInputProps('name')} /></form>;
}`,
    incorrect: `export function MemberForm() {
  const [name, setName] = useState('');
  return <div style={{ marginTop: 12, padding: 8 }}><input value={name} onChange={(e) => setName(e.target.value)} /></div>;
}`,
  },
  'nestjs-module-boundaries': {
    language: 'typescript',
    correct: `@Controller('members')
export class MembersController {
  constructor(private readonly membersService: MembersService) {}
  @Post()
  create(@Body() dto: CreateMemberDto): Promise<MemberResponseDto> { return this.membersService.create(dto); }
}`,
    incorrect: `@Controller('members')
export class MembersController {
  constructor(@Inject('DB') private readonly db: any) {} // controller owns raw persistence
  @Post()
  create(@Body() body: any) { return this.db.insert(body); }
}`,
  },
  'fastify-contracts-and-serialization': {
    language: 'typescript',
    correct: `fastify.post('/coupons/redeem', {
  schema: {
    body: { type: 'object', additionalProperties: false, required: ['code'], properties: { code: { type: 'string', minLength: 1 } } },
    response: { 200: { type: 'object', required: ['code', 'discountCents'], properties: { code: { type: 'string' }, discountCents: { type: 'integer' } } } },
  },
}, async (request) => couponService.redeem(request.actorId, request.body));`,
    incorrect: `fastify.post('/coupons/redeem', async (request, reply) => {
  // No input/response schema: accepts unknown fields and leaks internal DB columns.
  const row = await db.query.coupons.findFirst();
  return reply.send(row);
});`,
  },
  'critical-api-integrity-and-replay': {
    language: 'typescript',
    correct: `export async function executeIdempotentWrite(actorId: string, key: string, payloadSha256: string, run: () => Promise<Receipt>) {
  const existing = await idempotencyStore.find(actorId, key);
  if (existing) {
    if (existing.payloadSha256 !== payloadSha256) throw new ConflictError('Idempotency key reused with different payload');
    return existing.receipt;
  }
  return idempotencyStore.recordOnce(actorId, key, payloadSha256, run);
}`,
    incorrect: `export async function executeWrite(body: { retriedByClient?: boolean; amount: number }) {
  // Trusts a client flag instead of binding actor, operation, key, and payload digest.
  if (body.retriedByClient) return { ok: true };
  return ledger.charge(body.amount);
}`,
  },
  'drizzle-transaction-boundaries': {
    language: 'typescript',
    correct: `export async function redeemCoupon(db: DrizzleDb, actorId: string, code: string) {
  return db.transaction(async (tx) => {
    const updated = await tx.update(coupons).set({ status: 'redeemed' }).where(and(eq(coupons.code, code), eq(coupons.status, 'active'))).returning();
    if (updated.length === 0) throw new ConflictError('Coupon unavailable');
    return tx.insert(redemptions).values({ couponCode: code, actorId }).returning();
  });
}`,
    incorrect: `export async function redeemCoupon(db: DrizzleDb, actorId: string, code: string) {
  await db.update(coupons).set({ status: 'redeemed' }).where(eq(coupons.code, code));
  await externalWebhook.notify(actorId, code); // network call before second DB write risks partial state
  return db.insert(redemptions).values({ couponCode: code, actorId });
}`,
  },
  'postgresql-concurrency-invariants': {
    language: 'typescript',
    correct: `export async function consumeQuota(pool: Pool, tenantId: string, cost: number) {
  const res = await pool.query('UPDATE quotas SET remaining = remaining - $1 WHERE tenant_id = $2 AND remaining >= $1 RETURNING remaining', [cost, tenantId]);
  if (res.rowCount === 0) throw new QuotaExhaustedError(tenantId);
  return res.rows[0].remaining;
}`,
    incorrect: `export async function consumeQuota(pool: Pool, tenantId: string, cost: number) {
  const cur = await pool.query('SELECT remaining FROM quotas WHERE tenant_id = $1', [tenantId]);
  // Check-then-act race allows concurrent requests to overspend remaining quota.
  if (cur.rows[0].remaining >= cost) await pool.query('UPDATE quotas SET remaining = remaining - $1 WHERE tenant_id = $2', [cost, tenantId]);
}`,
  },
  'socketio-realtime-contracts': {
    language: 'typescript',
    correct: `io.on('connection', (socket) => {
  socket.on('room:join', async (req: JoinRoomV1, ack) => {
    if (!(await authz.canJoin(socket.data.userId, req.roomId))) return ack({ ok: false, error: 'forbidden' });
    await socket.join(\`tenant:\${socket.data.tenantId}:\${req.roomId}\`);
    return ack({ ok: true });
  });
});`,
    incorrect: `io.on('connection', (socket) => {
  socket.on('room:join', (roomName: string) => socket.join(roomName)); // trusts client room name without authz
});`,
  },
  'livekit-token-boundaries': {
    language: 'typescript',
    correct: `export async function mintRoomToken(userId: string, roomId: string) {
  await authz.assertParticipant(userId, roomId);
  const token = new AccessToken(env.LIVEKIT_KEY, env.LIVEKIT_SECRET, { identity: userId, ttl: '10m' });
  token.addGrant({ roomJoin: true, room: roomId, canPublish: true });
  return token.toJwt();
}`,
    incorrect: `export function mintRoomToken(req: { apiKey: string; room: string; identity: string }) {
  return new AccessToken(req.apiKey, process.env.LIVEKIT_SECRET, { identity: req.identity }).toJwt(); // unverified client input
}`,
  },
  'redis-delivery-semantics': {
    language: 'typescript',
    correct: `export async function enqueueEvent(redis: Redis, eventId: string, payload: string) {
  // Use durable Streams with owning key prefix and explicit consumer group recovery.
  return redis.xadd('orders:events:v1', '*', 'eventId', eventId, 'payload', payload);
}`,
    incorrect: `export async function enqueueEvent(redis: Redis, payload: string) {
  // Fire-and-forget Pub/Sub drops messages whenever a consumer reconnects.
  return redis.publish('events', payload);
}`,
  },
  'bullmq-idempotent-jobs': {
    language: 'typescript',
    correct: `export async function scheduleSettlement(queue: Queue, orderId: string) {
  return queue.add('settle-order', { orderId }, { jobId: \`settle:\${orderId}\`, attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
}`,
    incorrect: `export async function scheduleSettlement(queue: Queue, orderId: string) {
  // No jobId deduplication allows duplicate side effects on retry/re-enqueue.
  return queue.add('settle-order', { orderId });
}`,
  },
};

const GENERIC_IMPLEMENTATION_EXAMPLE = {
  language: 'text',
  correct: `function handle(request) {
  input = validate(request)        // transport -> validated contract
  return useCase(input)            // one use case owns the decision
}`,
  incorrect: `function handle(request) {
  row = persist(request)           // policy, persistence, and effects mixed
  return row                       // internal record exposed directly
}`,
};

export function validateTechnicalStandardRegistry(registry) {
  if (!registry || registry.schemaVersion !== 1 || !Array.isArray(registry.standards)) {
    throw usageError('Technical standard registry must contain schemaVersion 1 and a standards array.');
  }
  const snapshot = registry.snapshot;
  if (!snapshot || snapshot.status !== 'reviewed-offline-snapshot' || !ISO_DATE.test(snapshot.reviewedAt ?? '') || !Number.isInteger(snapshot.refreshAfterDays) || snapshot.refreshAfterDays < 1 || typeof snapshot.boundary !== 'string' || !snapshot.boundary) {
    throw usageError('Technical standard registry must declare a reviewed offline snapshot and refresh boundary.');
  }
  const ids = new Set();
  const sourceIds = new Set();
  for (const standard of registry.standards) {
    if (!standard || !STANDARD_ID.test(standard.id ?? '')) throw usageError('Each technical standard needs a safe kebab-case id.');
    if (ids.has(standard.id)) throw usageError(`Technical standard registry contains duplicate id: ${standard.id}`);
    ids.add(standard.id);
    if (typeof standard.title !== 'string' || !standard.title) throw usageError(`Technical standard ${standard.id} needs a title.`);
    const applies = standard.appliesTo;
    if (applies?.packsAny !== undefined) throw usageError(`Technical standard ${standard.id} must use exact package selectors, not broad stack selectors.`);
    if (standard.ownedByPacks !== undefined) {
      if (!Array.isArray(standard.ownedByPacks) || standard.ownedByPacks.some((id) => typeof id !== 'string' || !STANDARD_ID.test(id))
        || new Set(standard.ownedByPacks).size !== standard.ownedByPacks.length) {
        throw usageError(`Technical standard ${standard.id} has an invalid ownedByPacks list.`);
      }
    }
    const packagesAny = asSortedStrings(applies?.packagesAny);
    const dependenciesAny = applies?.dependenciesAny ?? [];
    if (!applies || (applies.always !== true && packagesAny.length === 0 && dependenciesAny.length === 0)) {
      throw usageError(`Technical standard ${standard.id} needs an explicit applicability condition.`);
    }
    if (packagesAny.some((name) => !PACKAGE_NAME.test(name))) throw usageError(`Technical standard ${standard.id} has an invalid package selector.`);
    if (!Array.isArray(dependenciesAny) || dependenciesAny.some((entry) => !entry || !ECOSYSTEM.test(entry.ecosystem ?? '') || typeof entry.name !== 'string' || !entry.name || entry.name.length > 512)) {
      throw usageError(`Technical standard ${standard.id} has an invalid dependency selector.`);
    }
    if (dependenciesAny.some((entry, index) => dependenciesAny.findIndex((candidate) => candidate.ecosystem === entry.ecosystem && candidate.name === entry.name) !== index)) {
      throw usageError(`Technical standard ${standard.id} has duplicate dependency selectors.`);
    }
    if (!Array.isArray(standard.sources) || standard.sources.length === 0) throw usageError(`Technical standard ${standard.id} needs at least one source.`);
    for (const source of standard.sources) {
      if (!source || !STANDARD_ID.test(source.id ?? '') || typeof source.kind !== 'string' || !source.kind || typeof source.title !== 'string' || !source.title || !ISO_DATE.test(source.retrievedAt ?? '')) {
        throw usageError(`Technical standard ${standard.id} has an invalid source.`);
      }
      if (source.kind !== 'governance-principle' && !/^https:\/\//.test(source.url ?? '')) {
        throw usageError(`Technical standard ${standard.id} source ${source.id} must use an HTTPS URL.`);
      }
      if (sourceIds.has(source.id)) throw usageError(`Technical standard registry contains duplicate source id: ${source.id}`);
      sourceIds.add(source.id);
    }
    for (const field of ['practices', 'verification', 'boundaries']) {
      if (!Array.isArray(standard[field]) || standard[field].length === 0 || standard[field].some((item) => typeof item !== 'string' || !item)) {
        throw usageError(`Technical standard ${standard.id} needs non-empty ${field}.`);
      }
    }
  }
  return registry;
}

const DEFAULT_TECHNICAL_STANDARD_REGISTRY_PATH = path.resolve(PACKAGE_ROOT, REGISTRY_PATH);
let cachedTechnicalStandardRegistry = null;

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) deepFreeze(item);
  return value;
}

export function loadTechnicalStandardRegistry(registryPath = DEFAULT_TECHNICAL_STANDARD_REGISTRY_PATH) {
  if (path.resolve(registryPath) === DEFAULT_TECHNICAL_STANDARD_REGISTRY_PATH) {
    return (cachedTechnicalStandardRegistry ??= deepFreeze(validateTechnicalStandardRegistry(readJson(DEFAULT_TECHNICAL_STANDARD_REGISTRY_PATH))));
  }
  return validateTechnicalStandardRegistry(readJson(registryPath));
}

function declaredPackages(config) {
  return asSortedStrings(config?.technologyPackages);
}

function detectedPackageNames(scan) {
  return asSortedStrings(Object.keys(scan.packageDependencies ?? {}));
}

function detectedDependencies(scan) {
  return (scan.dependencyFacts ?? []).map((fact) => ({
    ecosystem: fact.ecosystem,
    name: fact.name,
    sourcePath: fact.sourcePath,
    declaredVersion: fact.declaredVersion,
    resolvedVersion: fact.resolvedVersion,
  }));
}

const FRAMEWORK_STACK_PACKAGES = Object.freeze({
  'frontend-react': ['react'],
  'frontend-vue': ['vue'],
  'frontend-angular': ['@angular/core'],
});

function selectionReason(standard, installed, declared, dependencies, stackIds) {
  if (standard.appliesTo.always) return { kind: 'always', evidence: ['governance-baseline'] };
  const installedMatches = asSortedStrings(standard.appliesTo.packagesAny).filter((name) => installed.includes(name));
  if (installedMatches.length > 0) return { kind: 'installed-package', evidence: installedMatches };
  const declaredMatches = asSortedStrings(standard.appliesTo.packagesAny).filter((name) => declared.includes(name));
  if (declaredMatches.length > 0) return { kind: 'declared-technology', evidence: declaredMatches };
  const declaredDependencies = (standard.appliesTo.dependenciesAny ?? [])
    .filter((selector) => declared.includes(selector.name))
    .map((selector) => `${selector.ecosystem}:${selector.name}`);
  if (declaredDependencies.length > 0) return { kind: 'declared-framework-dependency', evidence: asSortedStrings(declaredDependencies) };
  const dependencyMatches = (standard.appliesTo.dependenciesAny ?? []).flatMap((selector) => dependencies
    .filter((fact) => fact.ecosystem === selector.ecosystem && fact.name === selector.name)
    .map((fact) => `${fact.ecosystem}:${fact.name}@${fact.sourcePath}`));
  if (dependencyMatches.length > 0) return { kind: 'installed-dependency', evidence: asSortedStrings(dependencyMatches) };
  // A selected frontend framework is an explicit greenfield decision even before
  // its manifest exists. A language-only backend stack does not imply Spring.
  const selectedFrameworks = stackIds.flatMap((id) => FRAMEWORK_STACK_PACKAGES[id] ?? []);
  const frameworkMatches = asSortedStrings(standard.appliesTo.packagesAny).filter((name) => selectedFrameworks.includes(name));
  if (frameworkMatches.length > 0) return { kind: 'selected-framework', evidence: frameworkMatches };
  return null;
}

export function selectTechnicalStandards(scan, config, registry = loadTechnicalStandardRegistry()) {
  const installedPackages = detectedPackageNames(scan);
  const configuredPackages = declaredPackages(config);
  const dependencies = detectedDependencies(scan);
  const stackIds = asSortedStrings(config?.stacks ?? scan.stacks?.map((stack) => stack.id));
  const selected = registry.standards
    .map((standard) => ({ standard, selection: selectionReason(standard, installedPackages, configuredPackages, dependencies, stackIds) }))
    .filter((entry) => entry.selection)
    .sort((left, right) => left.standard.id.localeCompare(right.standard.id));
  return {
    snapshot: registry.snapshot,
    installedPackages,
    configuredPackages,
    dependencies,
    stackIds,
    selected,
  };
}

function markdownList(values) {
  return values.map((value) => `- ${value}`).join('\n');
}

function sourcesMarkdown(sources) {
  return sources.map((source) => {
    const link = source.url ? `[${source.title}](${source.url})` : source.title;
    return `- ${link} — ${source.kind}; retrieved ${source.retrievedAt}.`;
  }).join('\n');
}

function orderedList(values) {
  return values.map((value, index) => `${index + 1}. ${value}`).join('\n');
}

function verificationRows(standard, commands, zh) {
  const trusted = commands.filter((command) => command.verification?.trust?.level === 'structurally-trusted');
  return standard.verification.map((scenario, index) => {
    const command = trusted[index % Math.max(trusted.length, 1)];
    const evidence = command ? `\`${command.command}\` in \`${command.verification.cwd}\`` : (zh ? '尚未验证；从栈路由的验证矩阵选择可信仓库命令' : 'not yet verified; select a trusted repository command from the stack router verification matrix');
    return `| ${scenario.replaceAll('|', '\\|')} | ${zh ? '行为与契约断言通过，失败路径可观察' : 'Behavior and contract assertions pass; failure paths remain observable'} | ${evidence} |`;
  }).join('\n');
}

function skillProfile(standard) {
  return standard.profile ?? (standard.id === 'software-design-and-verification' || standard.id === 'professional-testing' ? 'workflow' : 'implementation');
}

function primaryExampleLanguage(config, scan) {
  const stackIds = asSortedStrings(config?.stacks?.length ? config.stacks : scan?.stacks?.map((stack) => stack.id));
  if (stackIds.some((id) => ['frontend-react', 'frontend-vue', 'frontend-angular', 'frontend-svelte', 'backend-node'].includes(id))) return 'typescript';
  if (stackIds.includes('platform-rust')) return 'rust';
  if (stackIds.includes('backend-python')) return 'python';
  if (stackIds.includes('backend-go')) return 'go';
  if (stackIds.includes('backend-java')) return 'java';
  if (stackIds.includes('platform-dotnet')) return 'csharp';
  if (stackIds.includes('platform-c-cpp')) return 'cpp';
  return 'typescript';
}

function technicalSkill(standard, selection, snapshot, config, commands = [], exampleLanguage = 'typescript') {
  const zh = config.artifactLanguage === 'zh-CN';
  const profile = skillProfile(standard);
  const examples = UNIVERSAL_IMPLEMENTATION_EXAMPLES[standard.id]?.[exampleLanguage]
    ?? UNIVERSAL_IMPLEMENTATION_EXAMPLES[standard.id]?.typescript
    ?? IMPLEMENTATION_EXAMPLES[standard.id]
    ?? GENERIC_IMPLEMENTATION_EXAMPLE;
  const flow = standard.decisionFlow ?? (zh ? [
    '确认任务命中本 Skill 的技术证据和代码表面；不匹配则停止使用。',
    '读取相邻实现、测试和项目约定，区分已确认不变量与未验证假设。',
    '选择满足契约的最小实现形状，并在变更前明确异常、兼容性和副作用边界。',
    '运行验证矩阵中的仓库命令；无可信命令时明确记录为尚未验证。',
  ] : [
    'Confirm that the task matches both the declared technology evidence and the changed code surface; otherwise stop using this Skill.',
    'Read neighboring implementation, tests, and project conventions; separate confirmed invariants from unverified assumptions.',
    'Choose the smallest implementation shape that satisfies the contract, and state exception, compatibility, and side-effect boundaries before editing.',
    'Run the repository command named in the verification matrix; if none is trusted, record the result as not yet verified.',
  ]);
  const when = standard.triggers ?? (zh
    ? [`任务修改 ${standard.title} 所覆盖的生产代码、契约或验证。`, `扫描证据为 ${selection.kind}：${selection.evidence.join(', ')}。`]
    : [`The task changes production code, contracts, or verification covered by ${standard.title}.`, `Scanner evidence is ${selection.kind}: ${selection.evidence.join(', ')}.`]);
  const whenNot = standard.nonTriggers ?? (zh
    ? ['不要把本 Skill 用作业务需求、跨仓库授权或既有代码迁移许可。', '如果技术版本或代码表面不匹配，改用对应项目 Skill。']
    : ['Do not use this Skill as a business requirement, cross-repository authorization, or permission to migrate existing code.', 'Use a matching project Skill when the technology version or changed code surface does not match.']);
  const exceptionRows = standard.exceptions ?? standard.boundaries;
  const commandRows = verificationRows(standard, commands, zh);
  const shapeSections = profile === 'implementation' ? `
## ${zh ? 'Correct implementation shape' : 'Correct implementation shape'}

\`\`\`${examples.language}
${examples.correct}
\`\`\`

## ${zh ? 'Incorrect implementation shape' : 'Incorrect implementation shape'}

\`\`\`${examples.language}
${examples.incorrect}
\`\`\`
` : '';
  const testCaseInitCommand = `aicg test-case init . --scope <SCOPE> --format ${config.testing?.caseFormat ?? 'aicg-json-v2'} --output ${config.testing?.caseRoot ?? 'docs/ai/testing'} --yes`;
  const testingWorkflow = standard.id === 'professional-testing' ? `
## ${zh ? 'Formal testing workflow' : 'Formal testing workflow'}

- ${zh ? '配置格式' : 'Configured format'}: \`${config.testing?.caseFormat ?? 'aicg-json-v2'}\`
- ${zh ? '用例目录' : 'Case directory'}: \`${config.testing?.caseRoot ?? 'docs/ai/testing'}\`
- ${zh ? '报告目录' : 'Report directory'}: \`${config.testing?.reportRoot ?? 'reports/testing'}\`
- ${zh ? '报告语言' : 'Report language'}: \`${config.testing?.reportLanguage ?? 'en'}\`

1. ${zh ? '开发者交接已确认需求、开发文档、代码版本和变更风险；测试负责人建立或更新稳定 Case ID 的清单。' : 'Development hands off confirmed requirements, development docs, code version, and change risks; test ownership creates or updates stable Case IDs.'}
2. ${zh ? `首次执行运行 \`${testCaseInitCommand}\`。` : `For first execution run \`${testCaseInitCommand}\`.`}
3. ${zh ? '补全 schema v2 共享角色、环境、数据、覆盖决策与用例；使用 validate 校验后才能执行。' : 'Complete schema-v2 shared actors, environments, data, coverage decisions, and cases; validate before execution.'}
4. ${zh ? '使用 select 按 Case、优先级、标签或驱动生成最小执行包，一次只给 AI 当前用例和引用上下文。' : 'Use select by Case, priority, tag, or driver to produce a minimal packet; give the AI only the current cases and referenced context.'}
5. ${zh ? '执行结果必须回传范围、基线、清单摘要和执行包摘要；PASS/FAIL 关联仓库内真实证据文件。' : 'Results return scope, baseline, manifest digest, and packet digest; PASS/FAIL reference real repository evidence files.'}
6. ${zh ? '使用 record 原子写入结果账本、补齐 NOT_RUN 并生成报告；同一会话重复提交保持幂等。' : 'Use record to atomically update the ledger, fill NOT_RUN, and generate the report; replaying an identical session remains idempotent.'}
7. ${zh ? '报告必须把 AI 模拟真人、自动化与真实用户结果分开；真实用户执行需要明确授权。' : 'Reports keep AI-simulated-human, automated, and real-user results separate; real-user execution requires explicit authorization.'}
` : '';
  const content = `---
name: ${standard.id}
description: ${zh ? `当技术证据与变更表面匹配时，使用可执行的${standard.title}（\`${standard.id}\`）决策与验证流程。` : `Use the executable ${standard.title} (\`${standard.id}\`) decisions when technology evidence and the changed surface match.`}
---

# ${standard.title}

<!-- ${GENERATED_MARKER} -->

## When to use

${markdownList(when)}

## When not to use

${markdownList(whenNot)}

## Evidence and prerequisites

- ${zh ? '选择依据' : 'Selection'}: \`${selection.kind}\` (${selection.evidence.join(', ')})
- ${zh ? '来源状态' : 'Source status'}: \`${snapshot.status}\`; ${zh ? '审阅日期' : 'reviewed'} ${snapshot.reviewedAt}; ${zh ? `${snapshot.refreshAfterDays} 天后刷新` : `refresh after ${snapshot.refreshAfterDays} days`}.
- ${zh ? '开始前读取相邻实现、测试和仓库专属 Skill；它们可以收紧本通用标准。' : 'Read neighboring implementation, tests, and repository-specific Skills first; they may narrow this general standard.'}

## Required invariants

${markdownList(standard.practices)}

## Decision flow

${orderedList(flow)}
${shapeSections}
## Exceptions and escalation

${markdownList(exceptionRows)}
- ${zh ? '如果项目代码与本标准冲突，记录证据并请求负责人决定；不得静默改写整个项目。' : 'If project evidence conflicts with this standard, record it and request an owner decision; never rewrite the repository silently.'}

## Verification matrix

| ${zh ? '场景' : 'Scenario'} | ${zh ? '期望结果' : 'Expected result'} | ${zh ? '命令或证据状态' : 'Command or evidence status'} |
| --- | --- | --- |
${commandRows}
${testingWorkflow}

## Project evidence boundary

${markdownList(standard.boundaries)}

- ${zh ? '本 Skill 不证明项目已经实施该模式，也不证明完成真实用户验证。' : 'This Skill does not prove that the project implements the pattern or that real-user validation has occurred.'}

## Sources

${zh ? standard.sources.map((source) => `- ${source.url ? `[${source.title}](${source.url})` : source.title} — ${source.kind}；获取日期：${source.retrievedAt}。`).join('\n') : sourcesMarkdown(standard.sources)}
`;
  return { content, profile, quality: assertSkillQuality(content, { profile, id: standard.id, requireScope: true }) };
}

function technicalStandardsManifest(selection, config = {}) {
  const skillIds = selection.selected.map(({ standard }) => standard.id).join(',');
  return {
    schemaVersion: 1,
    snapshotRevision: computeRevisionTag('standards', `${selection.snapshot.reviewedAt}:${skillIds}`),
    status: selection.snapshot.status,
    reviewedAt: selection.snapshot.reviewedAt,
    refreshAfterDays: selection.snapshot.refreshAfterDays,
    boundary: config.artifactLanguage === 'zh-CN' ? '本注册表是所选主要来源的可复现离线快照，不声称已安装框架为最新版本或项目已强制执行所有规则。' : selection.snapshot.boundary,
    technologyEvidence: {
      installedPackages: selection.installedPackages,
      configuredPackages: selection.configuredPackages,
      dependencies: selection.dependencies,
      selectedStacks: selection.stackIds,
    },
    skills: selection.selected.map(({ standard, selection: reason }) => ({
      id: standard.id,
      title: standard.title,
      path: canonicalPath(`docs/ai/skills/standards/${standard.id}/SKILL.md`, config.governanceFootprint ?? 'compact'),
      applicability: reason,
      sources: standard.sources.map(sourceSnapshot),
      verification: standard.verification,
      boundaries: standard.boundaries,
      claimState: 'stated',
      quality: standard.quality,
      ...(standard.documentation ? { documentation: standard.documentation } : {}),
    })),
    generationVerification: {
      requiredCommand: 'aicg check .',
      boundary: config.artifactLanguage === 'zh-CN' ? '生成器验证受管产物完整性。框架与业务验证依赖具体项目，必须单独运行。' : 'The generator verifies managed artifact integrity. Framework and business verification remain project-specific and must be run separately.',
    },
  };
}

export function buildTechnicalStandardArtifacts(config, scan, registry = loadTechnicalStandardRegistry()) {
  const selection = selectTechnicalStandards(scan, config, registry);
  selection.selected = selection.selected.map((entry) => ({
    ...entry,
    standard: { ...entry.standard, ...(entry.standard.translations?.[config.artifactLanguage] ?? {}) },
  }));
  const exampleLanguage = primaryExampleLanguage(config, scan);
  const rendered = new Map(selection.selected.map(({ standard, selection: reason }) => {
    // Reusable technical standards must not drift whenever a project script is
    // added or renamed. Exact repository commands live in the generated stack
    // router, while this full-owned standard keeps a stable verification handoff.
    const skill = technicalSkill(standard, reason, selection.snapshot, config, [], exampleLanguage);
    standard.quality = skill.quality;
    return [standard.id, skill];
  }));
  const manifest = technicalStandardsManifest(selection, config);
  const artifacts = [{
    path: canonicalPath('docs/ai/technical-standards.json', config.governanceFootprint ?? 'compact'),
    content: stableJson(manifest),
    ownership: 'full',
    kind: 'technical-standard-manifest',
    source: 'technical-standard-registry',
  }];
  for (const { standard, selection: reason } of selection.selected) {
    const canonicalPath = `docs/ai/skills/standards/${standard.id}/SKILL.md`;
    const renderedSkill = rendered.get(standard.id).content;
    const { header, body } = humanDocumentFromSkill(renderedSkill);
    const compiled = compileDevelopmentDocument(scan.root, `docs/development/standards/${standard.id}.md`, body, header, canonicalPath);
    artifacts.push(compiled.document);
    standard.documentation = { path: compiled.document.path, sha256: compiled.sourceSha256 };
    const content = compiled.content;
    assertSkillQuality(content, { profile: rendered.get(standard.id).profile, id: standard.id, requireScope: true });
    artifacts.push({
      path: canonicalPath,
      content,
      ownership: 'full',
      kind: 'technical-standard-skill',
      source: 'technical-standard-registry',
    });
    const adapters = selectedSkillDirectories(config?.clients ?? []).map((directory) => `${directory}/${adapterSkillSuffix(canonicalPath)}`);
    for (const adapterPath of unique(adapters)) {
      artifacts.push({
        path: adapterPath,
        content: skillAdapterContent(canonicalPath, content),
        ownership: 'full',
        kind: 'technical-standard-adapter-skill',
        source: canonicalPath,
      });
    }
  }
  Object.assign(manifest, technicalStandardsManifest(selection, config));
  artifacts[0].content = stableJson(manifest);
  return { selection, manifest, artifacts };
}

export function technicalStandardsSummary(scan, config, registry = loadTechnicalStandardRegistry()) {
  const selection = selectTechnicalStandards(scan, config, registry);
  const exampleLanguage = primaryExampleLanguage(config, scan);
  selection.selected = selection.selected.map((entry) => {
    const standard = { ...entry.standard, ...(entry.standard.translations?.[config.artifactLanguage] ?? {}) };
    const rendered = technicalSkill(standard, entry.selection, selection.snapshot, config, [], exampleLanguage);
    return { ...entry, standard: { ...standard, quality: rendered.quality } };
  });
  const manifest = technicalStandardsManifest(selection, config);
  return {
    schemaVersion: 1,
    mode: 'read-only-preview',
    target: scan.root,
    status: manifest.status,
    reviewedAt: manifest.reviewedAt,
    refreshAfterDays: manifest.refreshAfterDays,
    technologyEvidence: manifest.technologyEvidence,
    skills: manifest.skills.map(({ path: skillPath, ...skill }) => ({ ...skill, generatedPath: skillPath })),
    verification: manifest.generationVerification,
    boundary: manifest.boundary,
  };
}
