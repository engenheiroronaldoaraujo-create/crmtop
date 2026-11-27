import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react"
import { useSearchParams } from "react-router-dom"
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  FileText,
  FlaskConical,
  Loader2,
   Megaphone,
   Paperclip,
   Pencil,
   Phone,
  Plus,
  Send,
  UserPlus,
  X,
  Zap,
  ZapOff,
  Mic,
  Square,
} from "lucide-react"
import { toast } from "sonner"

import { supabase } from "@/lib/supabase"
import { getSignedMediaUrl } from "@/lib/media-cache"
import {
  isAlertMuted,
  playNewMessageAlert,
  setAlertMuted,
  unlockAlertSound,
} from "@/lib/alert-sound"
import { proxyLinkConversationPhone, proxySendAudio, proxySendMedia, proxySendText } from "@/lib/api"
import { useAudioRecorder } from "@/hooks/use-audio-recorder"
import {
  contactDisplayName,
  cn,
  formatDayLabel,
  formatListTime,
  formatPhone,
  formatTime,
  isRealPhone,
  isSameDay,
  isValidPhoneInput,
  normalizePhoneInput,
} from "@/lib/utils"
import type {
  Conversation,
  ConversationSource,
  Message,
  MessageTemplate,
  Profile,
  Tag,
  WhatsAppInstance,
  Opportunity,
  Pipeline,
  PipelineStage,
} from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { useContactTags, useTags } from "@/hooks/use-tags"
import { useTemplates } from "@/hooks/use-templates"
import { useAI } from "@/hooks/use-ai"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Separator } from "@/components/ui/separator"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

type Filter = "all" | "mine" | "unassigned"

type SourceFilter = "all" | ConversationSource | "google" | "meta"

const NETWORK_FILTERS = ["google", "meta"] as const
type NetworkFilter = typeof NETWORK_FILTERS[number]

function isNetworkFilter(v: string): v is NetworkFilter {
  return (NETWORK_FILTERS as readonly string[]).includes(v)
}

const SOURCE_OPTIONS: [SourceFilter, string][] = [
  ["all", "Todas as origens"],
  ["ad", "Todos os anúncios"],
  ["google", "Google Ads"],
  ["meta", "Meta Ads"],
  ["campaign", "Campanhas"],
  ["landing", "Landing page"],
  ["organic", "Orgânico"],
  ["manual", "Manual"],
]

const SOURCE_BADGES: Partial<Record<ConversationSource, string>> = {
  ad: "Anúncio",
  campaign: "Campanha",
  landing: "Landing",
}

const SOURCE_MARK_OPTIONS: [ConversationSource, string][] = [
  ["ad", "Anúncio"],
  ["campaign", "Campanha"],
  ["landing", "Landing page"],
  ["organic", "Orgânico"],
  ["manual", "Manual"],
]

const SOURCE_FILTER_KEY = "chat-source-filter"

/** Garante objeto simples para source_meta (o banco pode ter null; em caso
 * de linha malformada, evita espalhar lixo no update). */
function asMetaObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** Resumo da atribuição de anúncio/UTM gravada em conversations.source_meta. */
function attributionLabel(conv: Conversation): string | null {
  if (!conv.source || conv.source === "organic" || conv.source === "manual") return null
  const meta = asMetaObject(conv.source_meta)
  const network = meta.network ?? meta.network_raw
  const campaign = meta.utm_campaign ?? meta.ad_id ?? meta.click_id
  const parts: string[] = []
  if (network) parts.push(String(network).toUpperCase())
  if (campaign) parts.push(String(campaign))
  return parts.length ? parts.join(" · ") : null
}

function attributionTitle(conv: Conversation): string {
  const meta = asMetaObject(conv.source_meta)
  return [
    `Origem: ${SOURCE_MARK_OPTIONS.find(([k]) => k === conv.source)?.[1] ?? conv.source}`,
    meta.network ?? meta.network_raw ? `Rede: ${String(meta.network ?? meta.network_raw)}` : null,
    meta.detected_via ? `Detecção: ${String(meta.detected_via)}` : null,
    meta.utm_source ? `UTM source: ${String(meta.utm_source)}` : null,
    meta.utm_medium ? `UTM medium: ${String(meta.utm_medium)}` : null,
    meta.utm_campaign ? `Campanha: ${String(meta.utm_campaign)}` : null,
    meta.ad_id ? `Ad ID: ${String(meta.ad_id)}` : null,
    meta.click_id ? `Click ID: ${String(meta.click_id)}` : null,
    conv.last_message_preview ? `Prévia: ${Array.from(String(conv.last_message_preview)).slice(0, 140).join("")}` : null,
  ].filter(Boolean).join("\n")
}

function initialSourceFilter(): SourceFilter {
  try {
    const stored = localStorage.getItem(SOURCE_FILTER_KEY)
    return SOURCE_OPTIONS.some(([key]) => key === stored)
      ? (stored as SourceFilter)
      : "all"
  } catch {
    return "all"
  }
}

const MESSAGE_PAGE_SIZE = 200

// ---------------------------------------------------------------------------
// Tag Manager (edit list of tags)
// ---------------------------------------------------------------------------

function TagManagerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { tags, loading, refresh, create, update, deactivate } = useTags()
  const [newName, setNewName] = useState("")
  const [newColor, setNewColor] = useState("#3b82f6")
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState("")
  const [editColor, setEditColor] = useState("#3b82f6")
  const [saving, setSaving] = useState(false)

  const handleCreate = async () => {
    if (!newName.trim()) return
    setSaving(true)
    try {
      await create({ name: newName.trim(), color: newColor })
      setNewName("")
      toast.success("Etiqueta criada")
    } catch (e: any) { toast.error(e.message) }
    finally { setSaving(false) }
  }

  const handleSaveEdit = async (id: string) => {
    if (!editName.trim()) return
    setSaving(true)
    try {
      await update(id, { name: editName.trim(), color: editColor })
      setEditingId(null)
      toast.success("Etiqueta atualizada")
    } catch (e: any) { toast.error(e.message) }
    finally { setSaving(false) }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Gerenciar etiquetas</DialogTitle>
          <DialogDescription>Criar, renomear, mudar cor ou desativar. Desativar não apaga o histórico de usos.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-1 overflow-auto">
          {loading && <p className="py-4 text-center text-sm text-muted-foreground">Carregando...</p>}
          {!loading && tags.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">Nenhuma etiqueta ativa</p>
          )}
          {tags.map((tag) => (
            <div key={tag.id} className="flex items-center gap-2 rounded border p-2">
              {editingId === tag.id ? (
                <>
                  <Input value={editName} onChange={(e) => setEditName(e.target.value)} className="h-8 flex-1" />
                  <input type="color" value={editColor} onChange={(e) => setEditColor(e.target.value)} className="h-8 w-10 cursor-pointer rounded p-0.5" />
                  <Button size="sm" className="h-8" disabled={saving} onClick={() => handleSaveEdit(tag.id)}>Salvar</Button>
                  <Button size="sm" variant="outline" className="h-8" onClick={() => setEditingId(null)}>Cancelar</Button>
                </>
              ) : (
                <>
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
                  <span className="min-w-0 flex-1 truncate text-sm">{tag.name}</span>
                  <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setEditingId(tag.id); setEditName(tag.name); setEditColor(tag.color ?? "#3b82f6") }}>
                    Editar
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs text-destructive"
                    onClick={async () => {
                      if (!window.confirm(`Desativar a etiqueta "${tag.name}"?`)) return
                      await deactivate(tag.id)
                      toast.success("Etiqueta desativada")
                    }}
                  >
                    Desativar
                  </Button>
                </>
              )}
            </div>
          ))}
        </div>
        <Separator />
        <div className="flex items-center gap-2">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nova etiqueta..." className="h-8 flex-1" />
          <input type="color" value={newColor} onChange={(e) => setNewColor(e.target.value)} className="h-8 w-10 cursor-pointer rounded p-0.5" title="Cor" />
          <Button size="sm" className="h-8" disabled={saving || !newName.trim()} onClick={handleCreate}>
            <Plus className="mr-1 h-3 w-3" /> Criar
          </Button>
        </div>
        <Button variant="outline" size="sm" className="w-full" onClick={() => refresh()}>
          Atualizar lista
        </Button>
      </DialogContent>
    </Dialog>
  )
}

function MediaMessage({ msg }: { msg: Message }) {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!msg.media_url) return
    let cancelled = false
    getSignedMediaUrl(msg.media_url).then((signed) => {
      if (!cancelled && signed) setUrl(signed)
    })
    return () => {
      cancelled = true
    }
  }, [msg.media_url])

  if (!msg.media_url) {
    // O upload ao Storage roda em background depois do INSERT, então há uma
    // janela em que a linha existe sem media_url. Distingue os três casos
    // para o usuário não interpretar "processando" como "não enviou".
    if (msg.type === "audio") {
      if (msg.status === "pending") {
        return (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Enviando áudio...
          </div>
        )
      }
      if (msg.status === "failed") {
        return (
          <div className="flex items-center gap-2 text-sm text-destructive">
            <Clock className="h-4 w-4" /> Áudio não enviado
          </div>
        )
      }
      return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Clock className="h-4 w-4" /> Áudio</div>
    }
    if (msg.type === "image") return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Paperclip className="h-4 w-4" /> Imagem</div>
    if (msg.type === "video") return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Paperclip className="h-4 w-4" /> Vídeo</div>
    if (msg.type === "document") return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Paperclip className="h-4 w-4" /> {msg.content || "Documento"}</div>
    return <span className="italic">Mídia indisponível</span>
  }
  if (!url) {
    return <Loader2 className="h-4 w-4 animate-spin" />
  }

  switch (msg.type) {
    case "image":
    case "sticker":
      return (
        <img
          src={url}
          alt={msg.content ?? "Imagem"}
          className={cn(
            "max-h-72 rounded-md object-cover",
            msg.type === "sticker" && "max-h-40 w-40 object-contain",
          )}
        />
      )
    case "audio":
      return <audio controls src={url} className="max-w-60" />
    case "video":
      return <video controls src={url} className="max-h-72 rounded-md" />
    case "document":
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-2 text-sm underline underline-offset-2"
        >
          <Paperclip className="h-4 w-4" />
          {msg.content || "Download"}
        </a>
      )
    default:
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="text-sm underline underline-offset-2"
        >
          Download
        </a>
      )
  }
}

/**
 * Bolha da mensagem — memoizada.
 *
 * Sem `memo`, cada tecla digitada na busca ou cada mensagem nova
 * re-renderizava as 200+ bolhas da conversa inteira.
 */
const MessageBubble = memo(function MessageBubble({
  msg,
  onRetry,
}: {
  msg: Message
  onRetry?: (m: Message) => void
}) {
  const outbound = msg.direction === "outbound"
  const showStatus = outbound
  return (
    <div className={cn("flex", outbound ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[75%] space-y-1 rounded-2xl px-3 py-2 text-sm shadow-sm",
          outbound
            ? "bg-blue-600 text-white"
            : "border border-border bg-card text-foreground",
        )}
      >
        {msg.media_url && <MediaMessage msg={msg} />}
        {msg.type === "audio" && msg.transcription && (
          <p
            className={cn(
              "max-w-xs border-t pt-1 text-[11px] italic leading-snug",
              outbound ? "border-white/20 text-primary-foreground/80" : "border-border text-muted-foreground",
            )}
          >
            {msg.transcription}
          </p>
        )}
        {msg.content && (
          <p className="whitespace-pre-wrap break-words">{msg.content}</p>
        )}
        {!msg.content && !msg.media_url && msg.type === "unknown" && (
          <p className="italic opacity-70">Mensagem não suportada</p>
        )}
        {outbound && msg.status === "failed" && (
          <div className="text-right">
            {msg.send_error && (
              <p className="mb-0.5 text-[10px] leading-tight opacity-90">
                Erro: {msg.send_error.split("\n")[0].slice(0, 90)}
              </p>
            )}
            {onRetry && msg.type === "text" && msg.id.startsWith("optimistic-") && (
              <button
                type="button"
                onClick={() => onRetry(msg)}
                className="text-[11px] font-medium underline underline-offset-2"
              >
                Tentar novamente
              </button>
            )}
          </div>
        )}
        <p
          className={cn(
            "text-right text-[10px] leading-none",
            outbound ? "text-primary-foreground/70" : "text-muted-foreground",
          )}
        >
          {formatTime(msg.sent_at)}
          {showStatus && <MessageStatus status={msg.status} />}
        </p>
      </div>
    </div>
  )
})

function MessageStatus({ status }: { status: Message["status"] }) {
  switch (status) {
    case "pending":
      return (
        <span className="ml-1" title="Pendente">
          <Clock className="h-3 w-3" />
        </span>
      )
    case "delivered":
      return (
        <span className="ml-1" title="Entregue">
          <CheckCheck className="h-3 w-3" />
        </span>
      )
    case "read":
      return (
        <span className="ml-1 text-sky-300" title="Lida">
          <CheckCheck className="h-3 w-3" />
        </span>
      )
    case "failed":
      return (
        <span className="ml-1 text-red-400" title="Falhou ao enviar">
          <AlertTriangle className="h-3 w-3" />
        </span>
      )
    default:
      return (
        <span className="ml-1" title="Enviada">
          <Check className="h-3 w-3" />
        </span>
      )
  }
}

/**
 * Item da lista de conversas — memoizado.
 *
 * A lista carrega até 500 conversas. Sem `memo`, digitar no campo de busca
 * re-renderizava as 500 linhas a cada tecla.
 */
const ConversationItem = memo(function ConversationItem({
  conv,
  selected,
  onSelect,
  tags = [],
}: {
  conv: Conversation
  selected: boolean
  onSelect: (id: string) => void
  tags?: Tag[]
}) {
  const name = conv.contact ? contactDisplayName(conv.contact) : conv.contact_id
  const closed = conv.status === "closed"
  const hasUnread = conv.unread_count > 0
  // Última mensagem foi do contato (sem resposta nossa) → moldura verde
  const awaitingReply = conv.last_message_inbound === true

  return (
    <button
      onClick={() => onSelect(conv.id)}
      className={cn(
        "flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-all",
        selected
          ? "border-blue-500 bg-blue-50 shadow-sm dark:border-blue-500/70 dark:bg-blue-500/10"
          : "border-border bg-card hover:border-blue-200 hover:bg-blue-50/50 dark:hover:border-blue-500/40 dark:hover:bg-blue-500/5",
        closed && "opacity-50",
        hasUnread && !selected && "border-l-4 border-l-blue-500 bg-blue-50/30 dark:bg-blue-500/10",
        awaitingReply && !selected && "border-2 border-green-500 bg-green-50/40 shadow-sm dark:bg-green-500/10",
      )}
    >
      <Avatar className={cn("mt-0.5 h-10 w-10 shrink-0", selected && "ring-2 ring-blue-500")}>
        <AvatarFallback className={cn(
          "text-sm font-semibold",
          selected ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700 dark:bg-secondary dark:text-secondary-foreground"
        )}>{name.slice(0, 2).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className={cn("flex min-w-0 items-center gap-1.5 text-sm", selected ? "font-bold text-blue-900 dark:text-blue-200" : "font-medium text-slate-800 dark:text-slate-100")}>
            <span className="truncate">{name}</span>
            {SOURCE_BADGES[conv.source] && (
              <Badge variant="secondary" className="h-4 shrink-0 gap-1 rounded-full bg-violet-100 px-1.5 text-[10px] font-semibold text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
                <Megaphone className="h-2.5 w-2.5" />
                {SOURCE_BADGES[conv.source]}
              </Badge>
            )}
          </p>
          {conv.last_message_at && (
            <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">
              {formatListTime(conv.last_message_at)}
            </span>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">
            {conv.contact && isRealPhone(conv.contact.phone) && formatPhone(conv.contact.phone)}
            {conv.assignee && (
              <span className="ml-1 inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
                <CheckCircle2 className="h-3 w-3" />
                {conv.assignee.full_name ?? "?"}
              </span>
            )}
          </p>
          {conv.unread_count > 0 && (
            <Badge className="h-5 min-w-5 shrink-0 justify-center rounded-full px-1.5 bg-blue-600 text-white">
              {conv.unread_count}
            </Badge>
          )}
        </div>
        {conv.last_message_preview && (
          <p className="truncate text-xs text-slate-400 dark:text-slate-500">
            {conv.last_message_preview}
          </p>
        )}
        {tags.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {tags.map((t) => (
              <span
                key={t.id}
                className="inline-flex max-w-full items-center gap-1 truncate rounded-full px-1.5 py-px text-[10px] font-semibold"
                style={{ backgroundColor: `${t.color ?? "#3b82f6"}22`, color: t.color ?? "#3b82f6" }}
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: t.color ?? "#3b82f6" }} />
                <span className="truncate">{t.name}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </button>
  )
})

export default function ChatPage() {
  const { user, profile } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()

  const [instances, setInstances] = useState<WhatsAppInstance[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [profiles, setProfiles] = useState<Pick<Profile, "id" | "full_name">[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [hasMoreOlder, setHasMoreOlder] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // Bolhas otimistas: enviadas localmente antes da confirmação do proxy.
  const [optimisticMsgs, setOptimisticMsgs] = useState<Message[]>([])
  const [loadingConversations, setLoadingConversations] = useState(true)
  const [filter, setFilter] = useState<Filter>("all")
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(initialSourceFilter)
  const [query, setQuery] = useState("")
  const [text, setText] = useState("")
  const [pendingFile, setPendingFile] = useState<{ file: File } | null>(null)

  // Gravação da bolha de voz. O `reset` no unmount/troca de conversa é do hook.
  const recorder = useAudioRecorder()
  const [sendingAudio, setSendingAudio] = useState(false)

  // SDR state for current conversation
  const [sdrStatus, setSdrStatus] = useState<string | null>(null)
  const [sdrToggling, setSdrToggling] = useState(false)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const selected = conversations.find((c) => c.id === selectedId) ?? null

  // AI
  const ai = useAI()
  const [aiResult, setAiResult] = useState<string | null>(null)
  const [aiTitle, setAiTitle] = useState("")

  // --- Funil: oportunidades do contato selecionado ---
  const [contactOpps, setContactOpps] = useState<Opportunity[]>([])
  const [pipelines, setPipelines] = useState<Pipeline[]>([])
  const [oppStages, setOppStages] = useState<PipelineStage[]>([])
  const [oppDialogOpen, setOppDialogOpen] = useState(false)
  const [oppSaving, setOppSaving] = useState(false)
  const [oppTitle, setOppTitle] = useState("")
  const [oppValue, setOppValue] = useState("")
  const [oppDesc, setOppDesc] = useState("")
  const [oppPipelineId, setOppPipelineId] = useState("")
  const [oppStageId, setOppStageId] = useState("")
  const [oppAllProfiles, setOppAllProfiles] = useState<Pick<Profile, "id" | "full_name">[]>([])
  void oppAllProfiles // reserved for assign dialog

  // --- Tags ---
  const { tags: allTags } = useTags()
  const { contactTags, addTag: addContactTag, removeTag: removeContactTag } = useContactTags(selected?.contact_id ?? null)
  const [tagSearch, setTagSearch] = useState("")
  const [tagMenuOpen, setTagMenuOpen] = useState(false)
  const [tagsManagerOpen, setTagsManagerOpen] = useState(false)

  // Mapa contact_id -> tags (para exibir no card da conversa)
  const [convTagsMap, setConvTagsMap] = useState<Record<string, Tag[] | undefined>>({})

  // Chave estável do conjunto de contatos: refetch de 1 conversa (realtime)
  // gera novo array `conversations`, mas os ids são os mesmos — sem isso as
  // tags seriam recarregadas a cada evento.
  const contactIdsKey = useMemo(() => {
    const ids = [...new Set(conversations.map((c) => c.contact_id).filter(Boolean))] as string[]
    return ids.sort().join(",")
  }, [conversations])

  useEffect(() => {
    if (!contactIdsKey) return
    const ids = contactIdsKey.split(",")
    // Chunking: até 500 ids numa única URL do PostgREST estoura o limite de
    // URI (413). O Pipeline já fazia chunking de 200; aqui faltava.
    const CHUNK = 200
    let cancelled = false
    const load = async () => {
      const map: Record<string, Tag[]> = {}
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK)
        const { data } = await supabase
          .from("contact_tags")
          .select("contact_id, tag:tags(id, name, color, is_active)")
          .in("contact_id", chunk)
        if (cancelled) return
        for (const row of data as any[] ?? []) {
          if (row.tag?.is_active) {
            if (!map[row.contact_id]) map[row.contact_id] = []
            if (!map[row.contact_id].some((t) => t.id === row.tag.id)) map[row.contact_id].push(row.tag as Tag)
          }
        }
      }
      if (!cancelled) setConvTagsMap((prev) => ({ ...prev, ...map }))
    }
    void load()
    return () => { cancelled = true }
  }, [contactIdsKey])

  // Reflete mudanças de etiquetas do contato selecionado no mapa dos cards
  useEffect(() => {
    const contactId = selected?.contact_id
    if (!contactId) return
    const tags = (contactTags as any[])
      .map((ct) => ct.tag)
      .filter((t) => t?.is_active)
    setConvTagsMap((prev) => ({ ...prev, [contactId]: tags }))
  }, [contactTags, selected?.contact_id])

  // --- Templates de resposta ---
  const { templates: allTemplates } = useTemplates()
  const [tplSearch, setTplSearch] = useState("")
  const visibleTemplates = useMemo(() => {
    const q = tplSearch.trim().toLowerCase()
    if (!q) return allTemplates
    return allTemplates.filter(
      (t) => t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q),
    )
  }, [allTemplates, tplSearch])

  const applyTemplate = (t: MessageTemplate) => {
    const name = selected?.contact ? contactDisplayName(selected.contact) : ""
    const resolved = t.body.split("{{nome}}").join(name)
    setText((prev) => (prev.trim() ? `${prev}\n${resolved}` : resolved))
  }

  const loadContactOpps = useCallback(async (contactId: string) => {
    const { data } = await supabase
      .from("opportunities")
      .select("*, stage:pipeline_stages(name, color), assignee:profiles(id, full_name)")
      .eq("contact_id", contactId)
      .order("created_at", { ascending: false })
    setContactOpps((data as unknown as Opportunity[]) ?? [])
  }, [])

  useEffect(() => {
    if (selected?.contact_id) loadContactOpps(selected.contact_id)
    else setContactOpps([])
  }, [selected?.contact_id, loadContactOpps])

  useEffect(() => {
    supabase.from("pipelines").select("*").eq("is_active", true).then(({ data }) => {
      const pls = (data ?? []) as Pipeline[]
      setPipelines(pls)
      if (pls.length > 0) setOppPipelineId((prev) => prev ?? pls[0].id)
    })
    supabase.from("profiles").select("id, full_name").order("full_name").then(({ data }) => {
      setOppAllProfiles((data as Pick<Profile, "id" | "full_name">[]) ?? [])
    })
  }, [])

  useEffect(() => {
    if (!oppPipelineId) return
    supabase.from("pipeline_stages").select("*").eq("pipeline_id", oppPipelineId).eq("is_active", true).order("position").then(({ data }) => {
      const sts = (data ?? []) as PipelineStage[]
      setOppStages(sts)
      if (sts.length > 0) setOppStageId(sts[0].id)
    })
  }, [oppPipelineId])

  const handleCreateOpp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selected?.contact_id) return
    setOppSaving(true)
    try {
      const { error } = await supabase.from("opportunities").insert({
        contact_id: selected.contact_id,
        pipeline_id: oppPipelineId,
        stage_id: oppStageId,
        title: oppTitle.trim() || `Oportunidade - ${contactDisplayName(selected.contact ?? {})}`,
        value: oppValue ? parseFloat(oppValue) : null,
        description: oppDesc.trim() || null,
        assigned_to: user?.id ?? null,
        created_by: user?.id ?? null,
        conversation_id: selected.id,
      })
      if (error) throw error
      setOppDialogOpen(false)
      setOppTitle("")
      setOppValue("")
      setOppDesc("")
      toast.success("Oportunidade criada no funil")
      loadContactOpps(selected.contact_id)
    } catch (err: any) {
      toast.error(err.message ?? "Erro ao criar oportunidade")
    } finally {
      setOppSaving(false)
    }
  }

  const openOppDialog = () => {
    setOppTitle("")
    setOppValue("")
    setOppDesc("")
    if (pipelines.length > 0) setOppPipelineId(pipelines[0].id)
    setOppDialogOpen(true)
  }

  const loadConversations = useCallback(async () => {
    let req = supabase
      .from("conversations")
      .select("*, contact:contacts(*), assignee:profiles(id, full_name)")
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(500)
    if (isNetworkFilter(sourceFilter)) {
      // `->>` extrai texto; `->` retornaria jsonb e o PostgREST tentaria
      // interpretar "google" como JSON (erro: invalid input syntax for type json).
      // O fallback em detected_via/gclid cobre conversas antigas gravadas
      // antes de existir a chave `network`.
      req = sourceFilter === "meta"
        ? req.eq("source", "ad").or("source_meta->>network.eq.meta,source_meta->>detected_via.eq.padrao_ctwa")
        : req.eq("source", "ad").or("source_meta->>network.eq.google,source_meta->>detected_via.eq.padrao_ctwa_google,source_meta->>gclid.not.is.null")
    } else if (sourceFilter !== "all") {
      req = req.eq("source", sourceFilter)
    }
    const { data, error } = await req
    if (error) {
      toast.error(error.message)
    } else {
      setConversations((data as unknown as Conversation[]) ?? [])
    }
    setLoadingConversations(false)
  }, [sourceFilter])

  useEffect(() => {
    try {
      localStorage.setItem(SOURCE_FILTER_KEY, sourceFilter)
    } catch {
      // modo privado/bloqueio de storage: filtro segue funcionando na sessão
    }
  }, [sourceFilter])

  const markRead = useCallback(async (id: string) => {
    // Otimista: zera o badge na hora; o realtime confirma depois.
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, unread_count: 0 } : c)),
    )
    await supabase.rpc("mark_conversation_read", { p_conversation_id: id })
  }, [])

  useEffect(() => {
    supabase
      .from("whatsapp_instances")
      .select("*")
      .order("created_at", { ascending: true })
      .then(({ data, error }) => {
        if (!error) setInstances((data as WhatsAppInstance[]) ?? [])
      })
    supabase
      .from("profiles")
      .select("id, full_name")
      .order("full_name")
      .then(({ data, error }) => {
        if (!error) setProfiles((data as Pick<Profile, "id" | "full_name">[]) ?? [])
      })
    loadConversations()
  }, [loadConversations])

  // Select conversation from URL (opened from Contacts, Pipeline, Agenda, etc.)
  useEffect(() => {
    const contactPhone = searchParams.get("contact")
    const conversationId = searchParams.get("conversation")
    const contactIdParam = searchParams.get("contactId")

    if (conversations.length > 0 && !selectedId) {
      if (conversationId) {
        // Open by conversation ID — always select; messages load independently
        const match = conversations.find((c) => c.id === conversationId)
        setSelectedId(match?.id ?? conversationId)
        if (!match) toast.info("Conversa encontrada — carregando por ID")
        setSearchParams({}, { replace: true })
      } else if (contactIdParam) {
        // Open by contact ID
        const match = conversations.find((c) => c.contact_id === contactIdParam)
        if (match) setSelectedId(match.id)
        else toast.info("Este contato ainda não possui conversa no inbox")
        setSearchParams({}, { replace: true })
      } else if (contactPhone) {
        // Open by contact phone (legacy)
        const match = conversations.find(
          (c) => c.contact && c.contact.phone === contactPhone,
        )
        if (match) setSelectedId(match.id)
        else toast.info("Este contato ainda não possui conversa no inbox")
        setSearchParams({}, { replace: true })
      }
    }
  }, [conversations, searchParams, selectedId, setSearchParams])

  // Conversa cujas mensagens estão na tela. Protege contra respostas
  // fora de ordem: trocar de conversa rápido (A → B → A) podia deixar as
  // mensagens de B na tela enquanto o fetch de A resolvia.
  const messagesConvRef = useRef<string | null>(null)

  // Recarrega as mensagens da conversa. Usado pelo effect inicial e também
  // depois de enviar mídia/áudio, para não depender só do realtime: o upload
  // do Storage roda em background e termina depois do INSERT, então o realtime
  // pode entregar a linha ainda sem media_url.
  const refreshMessages = useCallback(async (conversationId: string) => {
    const { data, error } = await supabase
      .from("messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("sent_at", { ascending: false })
      .limit(MESSAGE_PAGE_SIZE)
    if (error) return
    const rows = ((data as Message[]) ?? []).slice().reverse()

    // Resposta fora de ordem (troca rápida de conversa): descarta.
    if (messagesConvRef.current !== conversationId) return

    // MERGE, não replace.
    //
    // Antes era `setMessages(rows)`: trocar de conversa ou enviar um áudio
    // apagava o histórico já paginado — o usuário carregava 3 páginas de
    // mensagens antigas, enviava um áudio e tudo sumia (e o botão "Carregar
    // mensagens anteriores" reaparecia). `loadOlder` já fazia merge correto;
    // as duas funções usavam estratégias opostas.
    setMessages((prev) => {
      if (prev.length === 0) return rows
      const seen = new Set(rows.map((r) => r.id))
      const older = prev.filter((m) => !seen.has(m.id))
      // Mantém a ordem cronológica.
      return [...older, ...rows].sort((a, b) =>
        a.sent_at === b.sent_at ? a.id.localeCompare(b.id) : a.sent_at.localeCompare(b.sent_at),
      )
    })
    // Tem mais antigas só se a página veio cheia. Sem o `|| prevHasMore`:
    // antes o botão grudava em `true` para sempre depois da primeira vez
    // (ex.: conversa com 200+ msgs) e sugeria histórico onde não havia.
    setHasMoreOlder(rows.length === MESSAGE_PAGE_SIZE)
  }, [])

  // Load messages for the selected conversation and mark it read.
  useEffect(() => {
    setOptimisticMsgs([])
    messagesConvRef.current = selectedId ?? null
    if (!selectedId) {
      setMessages([])
      setHasMoreOlder(false)
      return
    }
    // Zera a lista ao trocar de conversa (o merge acima é só para a mesma
    // conversa): senão as mensagens da conversa anterior ficariam na tela.
    setMessages([])
    setHasMoreOlder(false)
    let active = true
    refreshMessages(selectedId).then(() => {
      if (active) markRead(selectedId)
    })
    return () => {
      active = false
    }
  }, [selectedId, markRead, refreshMessages])

  const loadOlder = useCallback(async () => {
    if (!selectedId || messages.length === 0) return
    setLoadingOlder(true)
    const oldest = messages[0]
    // Cursor COMPOSTO (sent_at, id).
    //
    // Só `sent_at` pulava mensagens: várias mensagens do WhatsApp chegam
    // com o mesmo timestamp (segundo) e `.lt("sent_at", ...)` exclui as de
    // mesmo instante — buracos no histórico.
    const { data, error } = await supabase
      .from("messages")
      .select("*")
      .eq("conversation_id", selectedId)
      .or(`sent_at.lt.${oldest.sent_at},and(sent_at.eq.${oldest.sent_at},id.lt.${oldest.id})`)
      .order("sent_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(MESSAGE_PAGE_SIZE)
    if (!error && data) {
      const rows = ((data as Message[]) ?? []).slice().reverse()
      if (rows.length < MESSAGE_PAGE_SIZE) setHasMoreOlder(false)
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id))
        return [...rows.filter((r) => !seen.has(r.id)), ...prev]
      })
    }
    setLoadingOlder(false)
  }, [selectedId, messages])

  // Load SDR status for selected conversation + realtime (ativação automática
  // e pausa por outro dispositivo mudam a linha sem recarregar a página).
  useEffect(() => {
    if (!selectedId) { setSdrStatus(null); return }
    supabase
      .from("sdr_conversations")
      .select("status")
      .eq("conversation_id", selectedId)
      .maybeSingle()
      .then(({ data }) => setSdrStatus(data?.status ?? null))
    const channel = supabase
      .channel(`crm-sdr-status-${selectedId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "sdr_conversations",
          filter: `conversation_id=eq.${selectedId}`,
        },
        (payload) => {
          const row = (payload.new ?? payload.old) as { status?: string } | null
          if (row?.status) setSdrStatus(row.status)
          else if (payload.eventType === "DELETE") setSdrStatus(null)
        },
      )
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [selectedId])

  // Guarda anti-interrupção: pausa automática quando o humano digita.
  const typingPauseRef = useRef<string | null>(null)

  const toggleSDR = async () => {
    if (!selectedId) return
    setSdrToggling(true)
    // OPT-IN por conversa: o SDR só entra se o humano ATIVAR aqui.
    // Sem linha (null) ou pausado → ativa. Ativo → pausa.
    const willPause = sdrStatus === "active"
    try {
      // Pausar/retomar o SDR via RPC.
      //
      // O `upsert` direto em `sdr_conversations` parou de funcionar depois
      // do hardening: `authenticated` só tem UPDATE/INSERT por coluna e o
      // `ON CONFLICT DO UPDATE` exige UPDATE de TABELA (403). O RPC é
      // SECURITY DEFINER (roda como dono) e ainda restringe o que o cliente
      // pode pedir — só pausar/retomar, nunca mexer no contador da IA.
      const { error } = await supabase.rpc("set_sdr_pause", {
        p_conversation_id: selectedId,
        p_paused: willPause,
      })
      if (error) throw error
      setSdrStatus(willPause ? "paused_human" : "active")
      if (!willPause) {
        // Reativou manualmente: o guarda de digitação pode pausar de novo
        // se o humano voltar a digitar (antes ficava cego após a 1a pausa).
        typingPauseRef.current = null
      }
      toast.success(willPause ? "SDR pausado nesta conversa" : "SDR ativado nesta conversa — a IA vai responder")
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setSdrToggling(false)
    }
  }

  // Guarda anti-interrupção: se o humano está digitando/gravando, o SDR
  // nunca pode entrar. Pausa automaticamente (uma vez por ativação) e
  // exige reativação manual pelo botão "SDR".
  const pauseSdrForHumanTyping = useCallback(async () => {
    if (!selectedId) return
    // Mesmo sem linha em sdr_conversations (SDR nunca ativo aqui) o humano
    // assumiu: cria o marcador paused_human para que a auto-ativação de
    // anúncio/landing nunca ligue a IA depois.
    if (typingPauseRef.current === selectedId) return
    typingPauseRef.current = selectedId
    try {
      const { error } = await supabase.rpc("set_sdr_pause", {
        p_conversation_id: selectedId,
        p_paused: true,
      })
      if (error) throw error
      setSdrStatus("paused_human")
      toast.info("SDR pausado — você assumiu a conversa")
    } catch {
      // best-effort: o gate do backend (exige 'active') já bloqueia a IA
      // mesmo se esta pausa falhar; não quebra a digitação.
      typingPauseRef.current = null
    }
  }, [selectedId])

  // Reseta o guarda ao trocar de conversa.
  useEffect(() => {
    typingPauseRef.current = null
  }, [selectedId])

  // Detecta digitação: texto no composer ou gravação de áudio em curso.
  const isHumanTyping = text.trim().length > 0 || recorder.status === "recording" || Boolean(recorder.recording)
  useEffect(() => {
    if (isHumanTyping) void pauseSdrForHumanTyping()
  }, [isHumanTyping, pauseSdrForHumanTyping])

  // Realtime: conversation list updates — debounce para não re-buscar a lista
  // inteira a cada evento de um burst (ex.: reconciliação de madrugada).
  useEffect(() => {
    let timer: number | undefined
    let alive = true
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (alive) loadConversations()
      }, 1500)
    }
    const channel = supabase
      .channel("crm-conversations")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations" },
        schedule,
      )
      .subscribe()
    return () => {
      alive = false
      window.clearTimeout(timer)
      supabase.removeChannel(channel)
    }
  }, [loadConversations])

  // Fallback da lista: previews e badges também dependem do realtime. Poll leve
  // (15s, só com a aba visível) para o inbox nunca ficar congelado.
  useEffect(() => {
    const iv = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadConversations()
    }, 15000)
    return () => window.clearInterval(iv)
  }, [loadConversations])

  // Aviso de inbound em qualquer conversa (inclusive a aberta na tela):
  // alerta sonoro/vibração a cada mensagem recebida.
  const pendingAlertRef = useRef(0)
  const alertTimerRef = useRef<number | undefined>(undefined)
  function queueInboundAlert() {
    pendingAlertRef.current += 1
    window.clearTimeout(alertTimerRef.current)
    alertTimerRef.current = window.setTimeout(() => {
      playNewMessageAlert(pendingAlertRef.current)
      pendingAlertRef.current = 0
    }, 500)
  }
  const [alertMuted, setAlertMutedState] = useState(() => isAlertMuted())
  function toggleAlertMuted() {
    const next = !isAlertMuted()
    setAlertMuted(next)
    setAlertMutedState(next)
    if (!next) playNewMessageAlert(1)
  }

  // Navegadores mobile só liberam áudio após um gesto: desbloqueia no 1º toque.
  useEffect(() => {
    const unlock = () => unlockAlertSound()
    window.addEventListener("pointerdown", unlock, { once: true })
    window.addEventListener("keydown", unlock, { once: true })
    return () => {
      window.removeEventListener("pointerdown", unlock)
      window.removeEventListener("keydown", unlock)
    }
  }, [])

  useEffect(() => {
    const channel = supabase
      .channel("crm-inbound-alert")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: "direction=eq.inbound",
        },
        (payload) => {
          const msg = payload.new as Message
          if (msg.direction === "inbound") queueInboundAlert()
        },
      )
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [])

  // Contador de não lidas no título da aba.
  const totalUnread = useMemo(
    () => conversations.reduce((sum, c) => sum + (c.unread_count ?? 0), 0),
    [conversations],
  )
  useEffect(() => {
    document.title = totalUnread > 0 ? `(${totalUnread}) CRM WhatsApp` : "CRM WhatsApp"
  }, [totalUnread])

  // Realtime: new messages in the selected conversation.
  useEffect(() => {
    if (!selectedId) return
    const channel = supabase
      .channel(`crm-messages-${selectedId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `conversation_id=eq.${selectedId}`,
        },
        (payload) => {
          const msg = payload.new as Message
          setMessages((prev) =>
            prev.some((m) => m.id === msg.id) ? prev : [...prev, msg],
          )
          // A linha real substitui a bolha otimista equivalente (mesmo texto
          // outbound na mesma conversa). Procura de trás para frente: com dois
          // textos iguais pendentes ("ok", "ok"), o realtime chega em ordem e
          // deve casar com o mais recente, não com o primeiro.
          if (msg.direction === "outbound") {
            setOptimisticMsgs((prev) => {
              let idx = -1
              for (let i = prev.length - 1; i >= 0; i--) {
                const o = prev[i]
                if (
                  o.conversation_id === msg.conversation_id &&
                  o.content === msg.content &&
                  o.status !== "failed"
                ) {
                  idx = i
                  break
                }
              }
              if (idx === -1) return prev
              const next = [...prev]
              next.splice(idx, 1)
              return next
            })
          }
          if (msg.direction === "inbound") markRead(selectedId)
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "messages",
          filter: `conversation_id=eq.${selectedId}`,
        },
        (payload) => {
          const msg = payload.new as Message
          setMessages((prev) =>
            prev.map((m) => (m.id === msg.id ? msg : m)),
          )
        },
      )
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [selectedId, markRead])

  // Fallback de mensagens: o realtime é o caminho principal, mas não é garantido
  // (WebSocket bloqueado em app desktop, rede instável, aba em background, PWA
  // com service worker antigo). Sem isto a conversa aberta ficava "travada" até
  // recarregar a página. refreshMessages faz MERGE, então é idempotente e não
  // perde as páginas antigas já carregadas.
  useEffect(() => {
    if (!selectedId) return
    const iv = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshMessages(selectedId)
    }, 5000)
    return () => window.clearInterval(iv)
  }, [selectedId, refreshMessages])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return conversations.filter((c) => {
      if (filter === "mine" && c.assigned_to !== user?.id) return false
      if (filter === "unassigned" && c.assigned_to !== null) return false
      if (q) {
        const name = c.contact ? contactDisplayName(c.contact).toLowerCase() : ""
        const phone = c.contact?.phone ?? ""
        const lid = c.contact?.lid ?? ""
        if (!name.includes(q) && !phone.includes(q) && !lid.includes(q)) return false
      }
      return true
    })
  }, [conversations, filter, query, user?.id])

  const instance = instances[0] ?? null

  // Handlers estáveis: sem `useCallback`, a identidade do `onSelect`/`onRetry`
  // mudava a cada render e o `React.memo` dos itens não tinha efeito.
  const handleSelect = useCallback((id: string) => {
    setSelectedId(id)
  }, [])

  async function handleAssign(conv: Conversation, assigneeId: string | null) {
    const { error } = await supabase
      .from("conversations")
      .update({ assigned_to: assigneeId })
      .eq("id", conv.id)
    if (error) toast.error(error.message)
  }

  // Chaves de atribuição de anúncio: ao marcar manualmente uma origem que
  // NÃO é anúncio, elas são descartadas (senão o próximo anúncio inbound
  // mesclaria e reverteria a marcação).
  const AD_META_KEYS = [
    "network", "network_raw", "ad_id", "click_id", "gclid", "fbclid",
    "cta_source_url", "detected_via", "utm_source", "utm_medium",
    "utm_campaign", "utm_term", "utm_content",
  ]

  async function handleSetSource(conv: Conversation, source: ConversationSource) {
    if (conv.source === source) return
    const base = asMetaObject(conv.source_meta)
    if (source !== "ad") {
      for (const k of AD_META_KEYS) delete base[k]
    }
    const sourceMeta = { ...base, marcado_manualmente: true }
    const { error } = await supabase
      .from("conversations")
      .update({ source, source_meta: sourceMeta })
      .eq("id", conv.id)
    if (error) {
      toast.error(error.message)
      return
    }
    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, source, source_meta: sourceMeta } : c)),
    )
  }

  // AI handlers
  async function handleAISummary() {
    if (!selected) return
    setAiTitle("Resumo da Conversa")
    setAiResult(null)
    const result = await ai.summarizeConversation(selected.id)
    if (result) {
      setAiResult(
        `**Resumo:** ${result.summary}\n\n` +
        `**Cliente deseja:** ${result.client_want}\n\n` +
        `**Necessidade:** ${result.needs}\n\n` +
        `**Objeções:** ${result.objections}\n\n` +
        `**Valor mencionado:** ${result.mentioned_value}\n\n` +
        `**Próximo passo:** ${result.next_step}`
      )
    }
  }

  async function handleAISuggestReply() {
    if (!selected) return
    setAiTitle("Sugestão de Resposta")
    setAiResult(null)
    const result = await ai.suggestReply(selected.id)
    if (result) {
      setAiResult(
        `**Resposta sugerida:**\n${result.reply}\n\n` +
        `**Tom:** ${result.tone}\n` +
        `**Confiança:** ${Math.round(result.confidence * 100)}%`
      )
    }
  }

  async function handleAIAnalyzeLead() {
    if (!selected) return
    setAiTitle("Análise do Lead")
    setAiResult(null)
    const result = await ai.analyzeLead(selected.id)
    if (result) {
      const tempIcon = result.temperature === "hot" ? "🔥" : result.temperature === "warm" ? "🟡" : "❄"
      setAiResult(
        `**Intenção:** ${result.intent}\n` +
        `**Temperatura:** ${tempIcon} ${result.temperature}\n` +
        `**Motivo:** ${result.temperature_reason}\n` +
        `**Confiança:** ${Math.round(result.confidence * 100)}%\n\n` +
        `**Estágio sugerido:** ${result.suggested_stage}\n` +
        `**Tags sugeridas:** ${result.suggested_tags.join(", ")}\n\n` +
        `**Próxima ação:** ${result.next_action}`
      )
    }
  }

  async function handleAISummaryClient() {
    if (!selected?.contact_id) return
    setAiTitle("Resumo do Cliente")
    setAiResult(null)
    const result = await ai.summarizeClient(selected.contact_id)
    if (result) setAiResult(result)
  }

  async function handleToggleStatus(conv: Conversation) {
    const next = conv.status === "open" ? "closed" : "open"
    const { error } = await supabase
      .from("conversations")
      .update({ status: next })
      .eq("id", conv.id)
    if (error) toast.error(error.message)
  }

  const [linkPhoneOpen, setLinkPhoneOpen] = useState(false)
  const [linkPhoneValue, setLinkPhoneValue] = useState("")
  const [linkPhoneSaving, setLinkPhoneSaving] = useState(false)

  function openLinkPhone() {
    setLinkPhoneValue("")
    setLinkPhoneOpen(true)
  }

  async function handleLinkPhone() {
    if (!selected) return
    // Regra única de telefone (lib/utils). A local (`length < 10 || > 13`)
    // aceitava 10/12/13 dígitos — telefones que o resto do app rejeita.
    const normalized = normalizePhoneInput(linkPhoneValue)
    if (!normalized || !isValidPhoneInput(linkPhoneValue)) {
      toast.error("Telefone inválido — use apenas números com DDI (ex.: 5511940136791)")
      return
    }
    setLinkPhoneSaving(true)
    try {
      await proxyLinkConversationPhone(selected.id, normalized)
      toast.success("Telefone vinculado ao contato")
      setLinkPhoneOpen(false)
      loadConversations()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Falha ao vincular telefone")
    } finally {
      setLinkPhoneSaving(false)
    }
  }

  // Precondições comuns ao envio de texto, mídia e áudio. Retorna o telefone
  // de destino quando o envio pode seguir, ou null (já avisou o usuário).
  function canSendNow(): string | null {
    if (!selected) return null
    if (!instance) {
      toast.error("Nenhuma instância configurada — veja Configurações")
      return null
    }
    if (instance.status !== "connected") {
      toast.error("WhatsApp não está conectado")
      return null
    }
    if (!selected.contact?.phone || !isRealPhone(selected.contact.phone)) {
      toast.error("Este contato não possui telefone cadastrado (contato via ID do WhatsApp).")
      return null
    }
    return selected.contact.phone
  }

  // Pausa o SDR com prazo: o envio não pode esperar o RPC para sempre, mas
  // também não pode correr com a IA. 2,5s é folga suficiente (p99 < 1s).
  async function pauseSdrBeforeSend() {
    try {
      await Promise.race([
        pauseSdrForHumanTyping(),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ])
    } catch {
      // best-effort: o proxy pausa no servidor de qualquer forma
    }
  }
  // Envia a gravação como bolha de voz.
  //
  // Regra deste handler: NUNCA destruir a bolha otimista por otimismo. A
  // versão anterior removia a bolha assim que a API devolvia 200 e contava
  // com o realtime para trazer a linha real. Quando o realtime não entrega
  // (ou a linha não foi persistida), a mensagem evaporava sem nenhum sinal —
  // "envia, não conclui e some da tela".
  //
  // Aqui a bolha é mantida e marcada como enviada, e a conversa é recarregada
  // explicitamente. O realtime, se vier, apenas reconcilia.
  async function handleSendAudio() {
    if (!selected || !recorder.recording || sendingAudio) return
    const targetPhone = canSendNow()
    if (targetPhone === null) return
    // Humano assumiu: garante SDR pausado antes de enviar (com prazo).
    await pauseSdrBeforeSend()

    const rec = recorder.recording
    const conversationId = selected.id
    const tempId = `optimistic-${crypto.randomUUID()}`
    const nowIso = new Date().toISOString()
    setOptimisticMsgs((prev) => [
      ...prev,
      {
        id: tempId,
        conversation_id: conversationId,
        evolution_message_id: null,
        direction: "outbound",
        sender_profile_id: user?.id ?? null,
        type: "audio",
        content: null,
        media_url: null,
        status: "pending",
        sent_at: nowIso,
        created_at: nowIso,
      },
    ])

    recorder.discard()
    setSendingAudio(true)
    try {
      const res = await proxySendAudio(
        selected.instance_id,
        targetPhone,
        rec.blob,
        rec.fileName,
        rec.durationMs,
      )
      const persistedId = res?.message?.id ?? null
      if (!persistedId) {
        // A API respondeu ok, mas a linha não foi gravada. Não dá para
        // fingir sucesso: a bolha fica em "falha" e dizemos o que houve.
        throw new Error(
          "O áudio foi aceito, mas não foi registrado no CRM. Tente novamente.",
        )
      }
      setOptimisticMsgs((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, status: "sent" as const } : m)),
      )
      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, last_message_inbound: false } : c)),
      )
      // Reconciliação determinística: o upload ao Storage termina em
      // background, então a primeira leitura costuma vir sem media_url.
      await refreshMessages(conversationId)
      setTimeout(() => {
        void refreshMessages(conversationId)
      }, 1500)
    } catch (err) {
      setOptimisticMsgs((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, status: "failed" as const } : m)),
      )
      toast.error(err instanceof Error ? err.message : "Falha ao enviar áudio")
    } finally {
      setSendingAudio(false)
    }
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault()
    if (!selected) return
    if (!text.trim() && !pendingFile) return
    const targetPhone = canSendNow()
    if (targetPhone === null) return
    // Humano assumiu: garante SDR pausado antes de enviar (com prazo).
    await pauseSdrBeforeSend()

    // UI otimista: a bolha aparece na hora com ⏱ pendente; o status vira ✓
    // quando o proxy confirma e a bolha real substitui via realtime.
    const tempId = `optimistic-${crypto.randomUUID()}`
    const nowIso = new Date().toISOString()
    const isMedia = Boolean(pendingFile)
    // O tipo real vem do MIME anexado: fixar "document" fazia um .ogg
    // aparecer como documento até a confirmação chegar.
    const optimisticType: Message["type"] = !isMedia
      ? "text"
      : pendingFile!.file.type.startsWith("audio/")
      ? "audio"
      : pendingFile!.file.type.startsWith("image/")
      ? "image"
      : pendingFile!.file.type.startsWith("video/")
      ? "video"
      : "document"
    const optimisticMsg: Message = {
      id: tempId,
      conversation_id: selected.id,
      evolution_message_id: null,
      direction: "outbound",
      sender_profile_id: user?.id ?? null,
      type: optimisticType,
      content: isMedia
        ? text.trim() || `📎 ${pendingFile!.file.name}`
        : text.trim(),
      media_url: null,
      status: "pending",
      sent_at: nowIso,
      created_at: nowIso,
    }
    setOptimisticMsgs((prev) => [...prev, optimisticMsg])

    const mediaFile = pendingFile?.file ?? null
    const mediaCaption = text.trim()
    setText("")
    setPendingFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ""
    try {
      if (isMedia && mediaFile) {
        const res = await proxySendMedia(
          selected.instance_id,
          targetPhone,
          mediaCaption,
          mediaFile.name,
          mediaFile,
        )
        // A bolha otimista de mídia só sai quando a linha REAL foi gravada.
        //
        // Antes ela era removida incondicionalmente: se a Evolution aceitasse
        // mas o INSERT no CRM falhasse, a mensagem sumia da tela sem
        // registro (o comentário nas linhas 1246-1254 documenta exatamente
        // esse bug, que só foi corrigido no caminho do áudio).
        //
        // O conteúdo também diverge: sem legenda, o otimista é "📎 nome.png"
        // e o servidor grava content=null — a reconciliação por conteúdo
        // (linha ~1050) nunca casava e a duplicata ficava na tela para sempre.
        const persistedId = res?.message?.id ?? null
        if (!persistedId) {
          setOptimisticMsgs((prev) =>
            prev.map((m) => (m.id === tempId ? { ...m, status: "failed" as const } : m)),
          )
          throw new Error(
            "A mídia foi aceita, mas não foi registrada no CRM. Tente novamente.",
          )
        }
        setOptimisticMsgs((prev) => prev.filter((m) => m.id !== tempId))
        // Reconciliação determinística: o upload ao Storage termina em
        // background, então a primeira leitura costuma vir sem media_url.
        await refreshMessages(selected.id)
        setTimeout(() => {
          void refreshMessages(selected.id)
        }, 1500)
      } else {
        await proxySendText(selected.instance_id, targetPhone, optimisticMsg.content ?? "", instance?.instance_name)
        setOptimisticMsgs((prev) =>
          prev.map((m) => (m.id === tempId ? { ...m, status: "sent" as const } : m)),
        )
        // Reparação determinística como nas mídias: se o realtime cair, a
        // bolha real vem na releitura em vez de ficar duplicada/pendente.
        await refreshMessages(selected.id)
      }
      // Nossa resposta remove a moldura verde do card
      setConversations((prev) =>
        prev.map((c) => (c.id === selected.id ? { ...c, last_message_inbound: false } : c)),
      )
    } catch (err) {
      setOptimisticMsgs((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, status: "failed" as const } : m)),
      )
      toast.error(err instanceof Error ? err.message : "Falha ao enviar")
    }
  }

  async function handleRetry(msg: Message) {
    if (!selected || !instance) return
    if (instance.status !== "connected") {
      toast.error("WhatsApp não está conectado")
      return
    }
    const text = (msg.content ?? "").trim()
    if (!text || msg.id.startsWith("optimistic-") === false) return
    // Reenvio precisa do mesmo guard de envio do composer: um contato sem
    // telefone (só LID) recebia `""` como destino em vez de um erro claro.
    const targetPhone = canSendNow()
    if (targetPhone === null) return
    // Humano assumiu: garante SDR pausado antes de reenviar (com prazo).
    await pauseSdrBeforeSend()
    setOptimisticMsgs((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, status: "pending" as const } : m)),
    )
    try {
      await proxySendText(selected.instance_id, targetPhone, text, instance.instance_name)
      setOptimisticMsgs((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, status: "sent" as const } : m)),
      )
      setConversations((prev) =>
        prev.map((c) => (c.id === selected.id ? { ...c, last_message_inbound: false } : c)),
      )
    } catch (err) {
      setOptimisticMsgs((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, status: "failed" as const } : m)),
      )
      toast.error(err instanceof Error ? err.message : "Falha ao reenviar")
    }
  }

  // Group messages by day for separators (reais + otimistas, ordenados).
  const mergedMessages = useMemo(() => {
    if (optimisticMsgs.length === 0) return messages
    return [...messages, ...optimisticMsgs].sort(
      (a, b) => new Date(a.sent_at).getTime() - new Date(b.sent_at).getTime(),
    )
  }, [messages, optimisticMsgs])

  const groupedMessages = useMemo(() => {
    const groups: { day: string; items: Message[] }[] = []
    for (const msg of mergedMessages) {
      const last = groups[groups.length - 1]
      if (last && isSameDay(last.day, msg.sent_at)) {
        last.items.push(msg)
      } else {
        groups.push({ day: msg.sent_at, items: [msg] })
      }
    }
    return groups
  }, [mergedMessages])

  const lastMessageId = mergedMessages[mergedMessages.length - 1]?.id ?? ""

  // Auto-scroll só quando a ÚLTIMA mensagem muda (envio/recebimento).
  // Carregar mensagens antigas (prepend) não mexe no scroll.
  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    })
  }, [lastMessageId])

  const contactName = selected?.contact
    ? contactDisplayName(selected.contact)
    : ""

  return (
    <>
    <div className="flex h-full min-h-0">
      {/* Left: conversation list — no mobile ocupa tudo e some quando há thread aberta */}
      <aside
        className={cn(
          "flex w-80 shrink-0 flex-col border-r border-border bg-card max-md:w-full",
          selectedId && "max-md:hidden",
        )}
      >
        <div className="border-b border-border bg-muted/40 p-3">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex gap-1">
              {(
                [
                  ["all", "Todas"],
                  ["mine", "Minhas"],
                  ["unassigned", "Sem dono"],
                ] as [Filter, string][]
              ).map(([key, label]) => (
                <Button
                  key={key}
                  size="sm"
                  variant={filter === key ? "default" : "ghost"}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <Select
              value={sourceFilter}
              onValueChange={(v) => setSourceFilter(v as SourceFilter)}
            >
              <SelectTrigger className="h-8 w-36 text-xs" aria-label="Filtrar por origem">
                <SelectValue placeholder="Origem" />
              </SelectTrigger>
              <SelectContent>
                {SOURCE_OPTIONS.map(([key, label]) => (
                  <SelectItem key={key} value={key} className="text-xs">
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Input
            placeholder="Buscar conversa..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="flex-1 space-y-1 overflow-y-auto p-2">
          {loadingConversations ? (
            <div className="space-y-2 p-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="p-4 text-center text-sm text-muted-foreground">
              {conversations.length === 0
                ? "Nenhuma conversa ainda. Quando alguém mandar mensagem, aparece aqui."
                : "Nada encontrado."}
            </p>
          ) : (
            filtered.map((c) => (
              <ConversationItem
                key={c.id}
                conv={c}
                selected={c.id === selectedId}
                onSelect={handleSelect}
                tags={convTagsMap[c.contact_id ?? ""] ?? []}
              />
            ))
          )}
        </div>
      </aside>

      {/* Right: thread — no mobile só aparece com conversa selecionada */}
      <section
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          !selectedId && "max-md:hidden",
        )}
      >
        {!selected ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
            {!instance && (
              <>
                <p className="text-sm">
                  Nenhuma instância do WhatsApp configurada.
                </p>
                {profile?.role === "admin" ? (
                  <p className="text-sm">
                    Vá em <b>Configurações → WhatsApp</b> para criar e parear.
                  </p>
                ) : (
                  <p className="text-sm">Peça ao admin para configurar o WhatsApp.</p>
                )}
              </>
            )}
            {instance && (
              <p className="text-sm">Selecione uma conversa para começar.</p>
            )}
          </div>
        ) : (
          <>
            <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-y-2 border-b border-border bg-card px-3 py-2 md:h-16 md:flex-nowrap md:px-4 md:py-0">
              <div className="flex min-w-0 items-center gap-2">
                {/* Volta pra lista no mobile */}
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 md:hidden"
                  title="Voltar para conversas"
                  aria-label="Voltar para conversas"
                  onClick={() => setSelectedId(null)}
                >
                  <ArrowLeft className="h-5 w-5" />
                </Button>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">{contactName}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {selected.contact && isRealPhone(selected.contact.phone)
                    ? formatPhone(selected.contact.phone)
                    : selected.contact?.lid
                      ? contactDisplayName(selected.contact)
                      : "WhatsApp"}
                  {" · "}
                  {instance
                    ? instance.status === "connected"
                      ? "conectado"
                      : "WhatsApp desconectado"
                    : "sem instância"}
                </p>
                {attributionLabel(selected) && (
                  <p
                    className="truncate text-[11px] font-semibold text-violet-600 dark:text-violet-300"
                    title={attributionTitle(selected)}
                  >
                    {SOURCE_BADGES[selected.source] ?? "Origem"} · {attributionLabel(selected)}
                  </p>
                )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleAlertMuted}
                  title={alertMuted ? "Ativar alerta sonoro" : "Silenciar alerta sonoro"}
                  aria-label={alertMuted ? "Ativar alerta sonoro" : "Silenciar alerta sonoro"}
                >
                  {alertMuted ? (
                    <BellOff className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <Bell className="h-4 w-4" />
                  )}
                </Button>
                {selected.assigned_to === user?.id ? (
                  <Badge variant="secondary">Atribuída a você</Badge>
                ) : selected.assigned_to ? (
                  <Badge variant="outline">
                    {selected.assignee?.full_name ?? "Atribuída"}
                  </Badge>
                ) : (
                  <Badge variant="outline">Não atribuída</Badge>
                )}
                <Button variant="outline" size="sm" onClick={openOppDialog}>
                  <FlaskConical className="mr-1 h-4 w-4" /> Adicionar ao Funil
                </Button>
                <Button
                  variant={sdrStatus === "active" ? "default" : "outline"}
                  size="sm"
                  onClick={toggleSDR}
                  disabled={sdrToggling}
                  className={sdrStatus === "active" ? "bg-green-600 hover:bg-green-700 text-white" : ""}
                >
                  {sdrToggling ? (
                    <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                  ) : sdrStatus === "active" ? (
                    <Zap className="mr-1 h-3 w-3" />
                  ) : (
                    <ZapOff className="mr-1 h-3 w-3" />
                  )}
                  {sdrStatus === "active" ? "SDR Ativo" : sdrStatus === "paused_human" ? "SDR Pausado" : "SDR Desligado"}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm">
                      ✨ IA
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem onClick={() => handleAISummary()}>
                      Resumir conversa
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleAISuggestReply()}>
                      Sugerir resposta
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleAIAnalyzeLead()}>
                      Analisar lead
                    </DropdownMenuItem>
                    {selected?.contact_id && (
                      <DropdownMenuItem onClick={() => handleAISummaryClient()}>
                        Resumo do cliente
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm">
                      <UserPlus className="mr-1 h-4 w-4" /> Atribuir
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuLabel>Atribuir conversa</DropdownMenuLabel>
                    <DropdownMenuItem onClick={() => handleAssign(selected, user?.id ?? null)}>
                      A mim
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {profiles
                      .filter((p) => p.id !== user?.id)
                      .map((p) => (
                        <DropdownMenuItem
                          key={p.id}
                          onClick={() => handleAssign(selected, p.id)}
                        >
                          {p.full_name ?? p.id.slice(0, 8)}
                        </DropdownMenuItem>
                      ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm">
                      <Megaphone className="mr-1 h-4 w-4" />
                      Origem: {SOURCE_MARK_OPTIONS.find(([k]) => k === selected.source)?.[1] ?? "Orgânico"}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuLabel>Marcar origem da conversa</DropdownMenuLabel>
                    {SOURCE_MARK_OPTIONS.map(([key, label]) => (
                      <DropdownMenuItem
                        key={key}
                        onClick={() => handleSetSource(selected, key)}
                      >
                        {selected.source === key ? "✓ " : ""}{label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleToggleStatus(selected)}
                >
                  {selected.status === "open" ? "Fechar" : "Reabrir"}
                </Button>
                {selected.contact && !isRealPhone(selected.contact.phone) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={openLinkPhone}
                  >
                    <Phone className="mr-1 h-4 w-4" /> Vincular telefone
                  </Button>
                )}
              </div>
            </header>

            {/* Etiquetas do contato */}
            {selected?.contact_id && (
              <div className="flex items-center gap-1 border-b bg-muted/20 px-4 py-1.5">
                {contactTags.map((ct: any) => (
                  <Badge
                    key={ct.tag_id}
                    variant="outline"
                    className="gap-1 text-xs"
                    style={{ borderColor: ct.tag?.color, color: ct.tag?.color }}
                  >
                    {ct.tag?.name}
                    <button
                      onClick={() => removeContactTag(ct.tag_id)}
                      className="ml-0.5 hover:text-destructive"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </Badge>
                ))}
                <DropdownMenu open={tagMenuOpen} onOpenChange={setTagMenuOpen}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs">
                      <Plus className="h-3 w-3" /> Etiqueta
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-56">
                    <div className="p-2">
                      <Input
                        placeholder="Buscar etiqueta..."
                        value={tagSearch}
                        onChange={(e) => setTagSearch(e.target.value)}
                        className="h-7 text-xs"
                      />
                    </div>
                    {allTags
                      .filter((t) => !tagSearch || t.name.toLowerCase().includes(tagSearch.toLowerCase()))
                      .map((tag) => {
                        const hasTag = contactTags.some((ct: any) => ct.tag_id === tag.id)
                        return (
                          <DropdownMenuItem
                            key={tag.id}
                            onClick={() => hasTag ? removeContactTag(tag.id) : addContactTag(tag.id)}
                          >
                            <span className="mr-2 h-2.5 w-2.5 rounded-full" style={{ backgroundColor: tag.color }} />
                            {tag.name}
                            {hasTag && <Check className="ml-auto h-3 w-3" />}
                          </DropdownMenuItem>
                        )
                      })}
                    {allTags.filter((t) => !tagSearch || t.name.toLowerCase().includes(tagSearch.toLowerCase())).length === 0 && (
                      <p className="p-2 text-center text-xs text-muted-foreground">Nenhuma etiqueta</p>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-xs"
                  title="Gerenciar etiquetas"
                  onClick={() => setTagsManagerOpen(true)}
                >
                  <Pencil className="h-3 w-3" /> Editar lista
                </Button>
              </div>
            )}

            {/* Oportunidades do contato */}
            {contactOpps.length > 0 && (
              <div className="border-b bg-muted/30 px-4 py-2">
                <p className="mb-1 text-xs font-semibold uppercase text-muted-foreground">
                  Oportunidades ({contactOpps.length})
                </p>
                <div className="flex flex-wrap gap-2">
                  {contactOpps.map((opp) => (
                    <div
                      key={opp.id}
                      className="flex items-center gap-2 rounded-md border bg-background px-2 py-1 text-xs"
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: (opp.stage as any)?.color ?? "#94a3b8" }}
                      />
                      <span className="font-medium">{opp.title}</span>
                      <span className="text-muted-foreground">
                        {(opp.stage as any)?.name ?? "—"}
                      </span>
                      {opp.status !== "open" && (
                        <Badge
                          variant={opp.status === "won" ? "default" : "destructive"}
                          className="h-4 px-1 text-[10px]"
                        >
                          {opp.status === "won" ? "Ganho" : "Perdido"}
                        </Badge>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* AI Result Panel */}
            {aiResult && (
              <div className="border-b bg-purple-50 px-4 py-3 dark:bg-purple-500/10">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1">
                    <p className="mb-1 text-xs font-semibold text-purple-700 dark:text-purple-300">✨ {aiTitle}</p>
                    <div className="whitespace-pre-wrap text-sm text-foreground">
                      {aiResult.split("\n").map((line, i) => {
                        if (line.startsWith("**") && line.endsWith("**")) {
                          return <p key={i} className="mt-1 font-semibold">{line.replace(/\*\*/g, "")}</p>
                        }
                        return <p key={i}>{line}</p>
                      })}
                    </div>
                  </div>
                  <button onClick={() => setAiResult(null)} className="text-purple-400 hover:text-purple-600 dark:text-purple-400 dark:hover:text-purple-300">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Loading indicator for AI */}
            {ai.loading && (
              <div className="border-b bg-purple-50 px-4 py-2 dark:bg-purple-500/10">
                <div className="flex items-center gap-2 text-sm text-purple-700 dark:text-purple-300">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  ✨ IA analisando...
                </div>
              </div>
            )}

            {/*
              role="log" + aria-live="polite": sem isso, um leitor de tela
              NÃO anuncia as mensagens recebidas — que é justamente o
              evento mais importante do app.
            */}
            <div
              ref={scrollRef}
              className="flex-1 space-y-3 overflow-y-auto p-4"
              role="log"
              aria-live="polite"
              aria-relevant="additions"
              aria-label="Mensagens da conversa"
              tabIndex={0}
            >
              {hasMoreOlder && (
                <div className="flex justify-center">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={loadOlder}
                    disabled={loadingOlder}
                  >
                    {loadingOlder ? (
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                    ) : null}
                    Carregar mensagens anteriores
                  </Button>
                </div>
              )}
              {groupedMessages.length === 0 ? (
                <p className="pt-10 text-center text-sm text-muted-foreground">
                  Sem mensagens nesta conversa.
                </p>
              ) : (
                groupedMessages.map((group) => (
                  <div key={group.day} className="space-y-3">
                    <div className="flex justify-center">
                      <span className="rounded-full bg-muted px-3 py-0.5 text-xs text-muted-foreground">
                        {formatDayLabel(group.day)}
                      </span>
                    </div>
                    {group.items.map((msg) => (
                      <MessageBubble key={msg.id} msg={msg} onRetry={handleRetry} />
                    ))}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={handleSend}
              className="flex shrink-0 items-end gap-2 border-t p-3"
            >
              {pendingFile && (
                <div className="flex max-w-60 items-center gap-2 rounded-md border bg-muted/50 px-2 py-1 text-xs">
                  <Paperclip className="h-3 w-3 shrink-0" />
                  <span className="truncate">{pendingFile.file.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingFile(null)
                      if (fileInputRef.current) fileInputRef.current.value = ""
                    }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) setPendingFile({ file })
                }}
              />
              {/* Gravação da bolha de voz. Durante a gravação o composer é
                  substituído pelo contador; no preview, aparece a barra com
                  duração e os botões de enviar/descartar. */}
              {recorder.status === "recording" ? (
                <div className="flex flex-1 items-center gap-3">
                  <span className="flex h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-red-500" />
                  <span className="font-mono text-sm tabular-nums text-muted-foreground">
                    {recorder.formattedDuration}
                  </span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-red-500 transition-[width]"
                      style={{
                        width: `${Math.min(100, (recorder.durationMs / (5 * 60 * 1000)) * 100)}%`,
                      }}
                    />
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={recorder.cancel}
                    title="Descartar gravação"
                    aria-label="Descartar gravação"
                  >
                    <X className="h-5 w-5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    onClick={recorder.stop}
                    title="Parar e revisar"
                    aria-label="Parar e revisar"
                  >
                    <Square className="h-4 w-4 fill-current" />
                  </Button>
                </div>
              ) : recorder.recording ? (
                <div className="flex flex-1 items-center gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <Mic className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="font-mono text-sm tabular-nums text-muted-foreground">
                    {recorder.formattedDuration}
                  </span>
                  <span className="flex-1 text-xs text-muted-foreground">
                    {recorder.isProcessing
                      ? "Preparando áudio..."
                      : recorder.conversionError
                      ? "Atenção: formato pode não chegar como mensagem de voz"
                      : "Áudio pronto para enviar"}
                  </span>
                  {recorder.isProcessing && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={recorder.discard}
                    title="Descartar"
                    aria-label="Descartar gravação"
                  >
                    <X className="h-5 w-5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    onClick={handleSendAudio}
                    disabled={sendingAudio}
                    title="Enviar áudio"
                    aria-label="Enviar áudio"
                  >
                    <Send className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <>
                  {recorder.isSupported && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={recorder.start}
                      disabled={recorder.status === "requesting"}
                      title="Gravar áudio"
                      aria-label="Gravar áudio"
                    >
                      <Mic className="h-5 w-5" />
                    </Button>
                  )}
                  <DropdownMenu onOpenChange={(open) => !open && setTplSearch("")}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        title="Templates de resposta"
                        aria-label="Templates de resposta"
                      >
                        <FileText className="h-5 w-5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-72">
                      <div className="p-2">
                        <Input
                          placeholder="Buscar template..."
                          value={tplSearch}
                          onChange={(e) => setTplSearch(e.target.value)}
                          className="h-7 text-xs"
                        />
                      </div>
                      {visibleTemplates.map((t) => (
                        <DropdownMenuItem
                          key={t.id}
                          onSelect={() => applyTemplate(t)}
                          className="flex-col items-start gap-0"
                        >
                          <span className="text-xs font-medium">{t.title}</span>
                          <span className="max-w-60 truncate text-[10px] text-muted-foreground">
                            {t.body}
                          </span>
                        </DropdownMenuItem>
                      ))}
                      {visibleTemplates.length === 0 && (
                        <p className="p-2 text-center text-xs text-muted-foreground">
                          Nenhum template cadastrado.
                        </p>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => fileInputRef.current?.click()}
                    title="Anexar"
                    aria-label="Anexar arquivo"
                  >
                    <Paperclip className="h-5 w-5" />
                  </Button>
                  <Input
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={pendingFile ? "Legenda (opcional)..." : "Digite uma mensagem..."}
                    className="flex-1"
                  />
                  <Button
                    type="submit"
                    size="icon"
                    disabled={!text.trim() && !pendingFile}
                    title="Enviar mensagem"
                    aria-label="Enviar mensagem"
                  >
                    <Send className="h-4 w-4" />
                  </Button>
                </>
              )}
            </form>
          </>
        )}
      </section>

      {/* Dialog: Criar Oportunidade no Funil */}
      <Dialog open={oppDialogOpen} onOpenChange={setOppDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Adicionar ao Funil</DialogTitle>
            <DialogDescription>
              Criar uma oportunidade para {selected?.contact ? contactDisplayName(selected.contact) : ""}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateOpp} className="space-y-4">
            <div className="space-y-2">
              <Label>Pipeline</Label>
              <Select value={oppPipelineId} onValueChange={setOppPipelineId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {pipelines.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Estágio</Label>
              <Select value={oppStageId} onValueChange={setOppStageId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {oppStages.map((s) => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="chat-opp-title">Título</Label>
              <Input
                id="chat-opp-title"
                value={oppTitle}
                onChange={(e) => setOppTitle(e.target.value)}
                placeholder="Ex: Serviço de rastreamento"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="chat-opp-value">Valor (R$)</Label>
                <Input
                  id="chat-opp-value"
                  type="number"
                  step="0.01"
                  min="0"
                  value={oppValue}
                  onChange={(e) => setOppValue(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div className="space-y-2">
                <Label>Responsável</Label>
                <Input value={profile?.full_name ?? ""} disabled />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="chat-opp-desc">Descrição</Label>
              <Textarea
                id="chat-opp-desc"
                value={oppDesc}
                onChange={(e) => setOppDesc(e.target.value)}
                placeholder="Detalhes..."
                rows={2}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOppDialogOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={oppSaving}>
                {oppSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Criar oportunidade
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog: Vincular telefone ao contato via ID (LID) */}
      <Dialog open={linkPhoneOpen} onOpenChange={setLinkPhoneOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Vincular telefone</DialogTitle>
            <DialogDescription>
              Este contato chegou só pelo ID do WhatsApp (LID). Informe o telefone
              com DDI para enviar mensagens e unificar o histórico.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="link-phone">Telefone (com DDI)</Label>
            <Input
              id="link-phone"
              autoFocus
              placeholder="5511940136791"
              value={linkPhoneValue}
              onChange={(e) => setLinkPhoneValue(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleLinkPhone()}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setLinkPhoneOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={handleLinkPhone} disabled={linkPhoneSaving}>
              {linkPhoneSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Vincular
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TagManagerDialog open={tagsManagerOpen} onOpenChange={setTagsManagerOpen} />
    </div>
    </>
  )
}
