package dev.greprepapp.app.feature.essay

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.api.ApiJson
import dev.greprepapp.api.models.Essay
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.api.models.EssayQuota
import dev.greprepapp.api.models.EssayRewrite
import dev.greprepapp.api.models.EssayScore
import dev.greprepapp.app.core.NetworkStatus
import dev.greprepapp.app.core.Ticker
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException

/**
 * Одно эссе (X9–X10): письмо с таймером и автосохранением, ожидание оценки «Читаем эссе…», оценка (вариант Б «Пометки
 * на тексте»), правка абзаца и «было — стало». Что показать, решает сервер: есть оценка — оценка, эссе пробника — только
 * чтение, иначе — письмо. Текст письма и правка абзаца — состояние Compose (не StateFlow): поле ввода читает его в том же
 * кадре, иначе курсор и набор клавиатуры сбивались бы. Этап и правка абзаца лежат и в SavedStateHandle; текст письма
 * переживает смерть процесса в черновике на устройстве.
 */
@HiltViewModel(assistedFactory = EssayViewModel.Factory::class)
class EssayViewModel
    @AssistedInject
    constructor(
        @Assisted private val essayId: String,
        private val repository: EssayRepository,
        private val clock: Clock,
        private val ticker: Ticker,
        network: NetworkStatus,
        private val savedState: SavedStateHandle,
    ) : ViewModel() {
        @AssistedFactory
        interface Factory {
            fun create(essayId: String): EssayViewModel
        }

        sealed interface Content {
            data object Loading : Content

            /**
             * Эссе не загрузилось: нет сети, сбой или его нет (404 not_found — тогда и черновик на устройстве уже стёрт,
             * EssayRepository.essay).
             */
            data class Unavailable(
                val problem: EssayProblem,
            ) : Content

            /** X9: тренировочное эссе без оценки. */
            data class Writing(
                val essay: Essay,
            ) : Content

            /** X10: эссе с оценкой; у пробника — только чтение, без «Переписать абзац». */
            data class Scored(
                val essay: Essay,
                val evaluation: EssayScore,
            ) : Content {
                val readOnly: Boolean get() = essay.kind == EssayKind.MOCK
            }

            /** Эссе пробника без оценки: текст только для чтения. */
            data class ReadOnly(
                val essay: Essay,
            ) : Content
        }

        /** Этап оценённого эссе: оценка, правка абзаца или «было — стало». */
        sealed interface Stage {
            data object Score : Stage

            data class Edit(
                val paragraph: Int,
            ) : Stage

            data class Result(
                val rewriteId: String,
            ) : Stage
        }

        /**
         * Удаление эссе тренировки (#78): окно «Удалить эссе?» открыто (asking), запрос в пути (busy), почему не удалилось —
         * в окне над кнопками (problem: Offline, Pending — идёт оценка, остальное — «не получилось»), удалено (done) —
         * экран закрывается.
         */
        data class Deletion(
            val asking: Boolean = false,
            val busy: Boolean = false,
            val problem: EssayProblem? = null,
            val done: Boolean = false,
        )

        data class UiState(
            val content: Content = Content.Loading,
            val stage: Stage = Stage.Score,
            /** «Читаем эссе…»: оценка в пути или сервер ещё оценивает (ответ потерялся, оценка шла при открытии). */
            val evaluating: Boolean = false,
            /** Проверка абзаца в пути или сервер ещё её доводит. */
            val checking: Boolean = false,
            /** Последнее действие не удалось: текст — по коду. */
            val problem: EssayProblem? = null,
            val quota: EssayQuota? = null,
            /** Набранное не записалось на устройство, а сервер недоступен: надёжной копии пока нет. */
            val unsafe: Boolean = false,
            val deletion: Deletion = Deletion(),
        ) {
            /**
             * Корзина «Удалить эссе» в шапке (#78, решение Даши 14.12.2026): у эссе тренировки — на письме и на оценке; у
             * эссе пробника её нет (оно принадлежит попытке, сервер ответил бы 409 essay_read_only), во время оценки и
             * проверки абзаца — тоже (сервер ответил бы 409 essay_evaluation_pending).
             */
            val canDelete: Boolean
                get() =
                    !deletion.done &&
                        !evaluating &&
                        !checking &&
                        when (content) {
                            is Content.Writing -> true
                            is Content.Scored -> !content.readOnly && stage == Stage.Score
                            else -> false
                        }
        }

        /** Таймер 30 минут: сколько осталось; ноль — «время вышло», а писать можно дальше. */
        data class Timer(
            val left: Duration,
        ) {
            val expired: Boolean get() = left.isZero
        }

        private val mutableState = MutableStateFlow(UiState(stage = restoredStage()))
        val state: StateFlow<UiState> = mutableState.asStateFlow()
        private val mutableTimer = MutableStateFlow<Timer?>(null)
        val timer: StateFlow<Timer?> = mutableTimer.asStateFlow()

        /** Текст эссе в поле письма. */
        var body by mutableStateOf("")
            private set

        var words by mutableIntStateOf(0)
            private set

        /**
         * Правки абзацев по номеру абзаца: ушёл к другому абзацу и вернулся — набранное на месте, как у веба и Apple. Лежат
         * и в SavedStateHandle: переживают смерть процесса.
         */
        private var paragraphDrafts: Map<Int, String> = restoredDrafts()

        /** Текст абзаца в правке: своя правка этого абзаца или текст сервера. */
        var editText by mutableStateOf((restoredStage() as? Stage.Edit)?.let { paragraphDrafts[it.paragraph] } ?: "")
            private set

        private var loading: Job? = null
        private var ticking: Job? = null
        private var startedAt: Instant? = null
        private var lastSavedAt = 0L

        /**
         * Отметка сохранения на сервере + 1 с. Сервер хранит отметки целыми секундами и отдаёт ровно их; правка с отметкой
         * не позже сохранённой при отстающих часах проиграла бы ей — сервер молча (204) отбросил бы её и оценил старый текст.
         */
        private var serverFloor = 0L
        private var lastSentAt = 0L
        private var dirty = false

        /**
         * Оценка или проверка оборвалась без ответа, а ожидание кончилось ничем (нет сети): сервер мог её довести. Перед
         * новой сначала спросить эссе — иначе вторая отправка потратила бы вторую оценку.
         */
        private var unsure = false

        /** Ожидание оценки или проверки, которую доводит сервер: getEssay раз в POLL_EVERY, пока не кончится evaluating. */
        private var awaiting: Job? = null

        /** Что ждём от сервера. */
        private enum class Awaited { Score, Rewrite }

        init {
            load()
            viewModelScope.launch { repository.quota.collect { quota -> mutableState.update { it.copy(quota = quota ?: it.quota) } } }
            viewModelScope.launch {
                repository.unsafeDrafts.map { essayId in it }.distinctUntilChanged().collect { unsafe ->
                    mutableState.update { it.copy(unsafe = unsafe) }
                }
            }
            viewModelScope.launch {
                network.isOnline.filter { it }.collect {
                    val content = mutableState.value.content
                    if (content is Content.Unavailable && content.problem == EssayProblem.Offline) load()
                    if (writes()) repository.flush(essayId)
                }
            }
        }

        /** Письмо, чей текст ещё уходит на сервер: удаляемое и удалённое эссе ничего не отправляет. */
        private fun writes(): Boolean =
            mutableState.value.content is Content.Writing && mutableState.value.deletion.let { !it.busy && !it.done }

        fun load() {
            if (loading?.isActive == true) return
            if (mutableState.value.content is Content.Unavailable) mutableState.update { it.copy(content = Content.Loading) }
            loading =
                viewModelScope.launch {
                    when (val result = repository.open(essayId)) {
                        is EssayResult.Ok -> adopt(result.value.essay, result.value.draft)
                        is EssayResult.Failed -> mutableState.update { it.copy(content = Content.Unavailable(result.problem)) }
                    }
                }
        }

        /** draft — черновик, прочитанный вместе с essay (EssayRepository.open); оценённому эссе он не нужен. */
        private suspend fun adopt(
            essay: Essay,
            draft: EssayDraft?,
        ) {
            val evaluation = essay.evaluation
            val content =
                when {
                    evaluation != null -> {
                        Content.Scored(essay, evaluation)
                    }

                    essay.kind == EssayKind.MOCK -> {
                        Content.ReadOnly(essay)
                    }

                    else -> {
                        // Черновик на устройстве строго новее текста сервера (набран без сети, приложение закрыли до
                        // отправки) — на экран он и уходит со своей отметкой. Не новее (та же секунда или раньше) — на
                        // экране текст сервера, а черновик забыт: равную секунду сервер принял бы и затёр свой текст.
                        // Часы — устройства в обоих случаях: по ним сервер и хранит.
                        val serverSaved = parseTime(essay.savedAt)?.toEpochMilli() ?: 0
                        val local = draft != null && draft.savedAtMillis > serverSaved
                        if (draft != null && !local) repository.forgetDraft(essay.id)
                        showBody(if (local) draft.body else essay.body)
                        serverFloor = serverSaved + SECOND_MS
                        lastSavedAt = if (local) draft.savedAtMillis else 0
                        dirty = local && draft.unsent
                        startedAt = parseTime(essay.startedAt)?.takeIf { essay.timed }
                        Content.Writing(essay)
                    }
                }
            mutableState.update {
                it.copy(
                    content = content,
                    stage = if (content is Content.Scored) validStage(it.stage, content) else Stage.Score,
                    // Сервер ещё оценивает (ушли с «Читаем эссе…» или ответ потерялся): ждать, а не отправлять снова.
                    evaluating = essay.evaluating,
                )
            }
            if (content is Content.Writing) startTicking() else stopTicking()
            // Правка абзаца после смерти процесса: своя правка или, если её не было, текст сервера.
            (mutableState.value.stage as? Stage.Edit)?.let { edit ->
                editText = paragraphDrafts[edit.paragraph] ?: essayParagraphs(essay.body).getOrNull(edit.paragraph).orEmpty()
            }
            if (essay.evaluating) await(if (content is Content.Scored) Awaited.Rewrite else Awaited.Score)
        }

        // ---------- Письмо (X9) ----------

        fun edit(text: String) {
            // Пока эссе удаляется, набранное некуда сохранить: черновик удалённого эссе остался бы на устройстве.
            if (mutableState.value.content !is Content.Writing || mutableState.value.deletion.let { it.busy || it.done }) return
            val value = text.take(ESSAY_MAX_LENGTH)
            if (value == body) return
            showBody(value)
            dirty = true
            repository.keepDraft(essayId, value, nextMark())?.let { lastSavedAt = it }
            if (mutableState.value.problem != null) mutableState.update { it.copy(problem = null) }
        }

        /** Свернули приложение или ушли с экрана: набранное уходит на сервер, не дожидаясь двух секунд. */
        fun flush() {
            if (writes()) {
                dirty = false
                repository.flush(essayId)
            }
        }

        fun submit() {
            val writing = mutableState.value.content as? Content.Writing ?: return
            if (mutableState.value.evaluating || mutableState.value.deletion.let { it.busy || it.done }) return
            mutableState.update { it.copy(evaluating = true, problem = null) }
            viewModelScope.launch {
                if (unsure && !confirmed(Awaited.Score)) return@launch
                dirty = false
                val saved = repository.sendDraft(essayId)
                if (saved is EssayResult.Failed) {
                    fail(saved.problem)
                    return@launch
                }
                val minutes = startedAt?.let { writingMinutes(it, clock.instant()) }
                when (val result = repository.evaluate(essayId, minutes)) {
                    is EssayResult.Ok -> {
                        val evaluation = result.value.evaluation
                        val essay =
                            writing.essay.copy(
                                body = evaluation.body,
                                words = evaluation.words,
                                evaluation = evaluation,
                                rewrites = emptyList(),
                            )
                        stopTicking()
                        mutableState.update {
                            it.copy(
                                content = Content.Scored(essay, evaluation),
                                stage = Stage.Score,
                                evaluating = false,
                            )
                        }
                        saveStage(Stage.Score)
                    }

                    is EssayResult.Failed -> {
                        afterRefusal(result.problem, Awaited.Score)
                    }
                }
            }
        }

        private fun fail(problem: EssayProblem) {
            mutableState.update { it.copy(evaluating = false, checking = false, problem = problem) }
        }

        /**
         * Оценка или проверка не вернула ответа. Уже идёт (409) — ждать её. Обрыв или ответ не по договору — сервер мог
         * её принять и довести: тоже ждать, а не отправлять снова. Остальные отказы — до модели, лимит не тронут.
         */
        private fun afterRefusal(
            problem: EssayProblem,
            what: Awaited,
        ) {
            when (problem) {
                EssayProblem.Pending, EssayProblem.Offline, EssayProblem.Failed -> {
                    unsure = problem != EssayProblem.Pending
                    await(what)
                }

                else -> {
                    fail(problem)
                }
            }
        }

        /**
         * Перед новой отправкой после потерянного ответа: что у сервера. Идёт — ждать; уже есть оценка или новая проверка
         * абзаца — показать её; нет — можно отправлять. true — отправлять. Не узнали — не отправлять: вторая отправка могла
         * бы потратить вторую оценку.
         */
        private suspend fun confirmed(what: Awaited): Boolean {
            val known = knownRewrites()
            return when (val fresh = repository.essay(essayId)) {
                is EssayResult.Ok -> {
                    val essay = fresh.value
                    when {
                        essay.evaluating -> {
                            await(what)
                            false
                        }

                        what == Awaited.Score && essay.evaluation != null -> {
                            settle(what, essay, known)
                            false
                        }

                        what == Awaited.Rewrite && essay.rewrites.any { it.id !in known } -> {
                            settle(what, essay, known)
                            false
                        }

                        else -> {
                            unsure = false
                            true
                        }
                    }
                }

                is EssayResult.Failed -> {
                    fail(fresh.problem)
                    false
                }
            }
        }

        /**
         * Ждать, пока сервер доведёт оценку или проверку: на экране «Читаем эссе…» (оценка) или занятая «Проверить абзац»
         * (правка), запрос эссе — раз в POLL_EVERY по тикам таймера, не дольше AWAIT_MAX (оценка на сервере идёт до трёх
         * минут). Отправить заново за это время нельзя: кнопки заняты.
         */
        private fun await(what: Awaited) {
            awaiting?.cancel()
            val known = knownRewrites()
            val since = clock.instant()
            var polled: Instant? = null
            var lastProblem: EssayProblem? = null
            mutableState.update {
                if (what == Awaited.Rewrite && it.stage is Stage.Edit) it.copy(checking = true) else it.copy(evaluating = true)
            }
            awaiting =
                viewModelScope.launch {
                    ticker.ticks().first {
                        val now = clock.instant()
                        val previous = polled
                        if (previous != null && Duration.between(previous, now) < POLL_EVERY) return@first false
                        polled = now
                        when (val fresh = repository.essay(essayId)) {
                            is EssayResult.Ok -> {
                                if (!fresh.value.evaluating) {
                                    settle(what, fresh.value, known)
                                    return@first true
                                }
                                lastProblem = null
                            }

                            is EssayResult.Failed -> {
                                lastProblem = fresh.problem
                            }
                        }
                        if (Duration.between(since, now) < AWAIT_MAX) return@first false
                        // Сервер так и не ответил, что закончил: отправлять снова — только после новой сверки (unsure).
                        unsure = true
                        fail(lastProblem ?: EssayProblem.ScoringFailed)
                        true
                    }
                }
        }

        /** Сервер закончил: показать оценку или новую проверку абзаца; нет их — оценка не удалась и не потрачена. */
        private suspend fun settle(
            what: Awaited,
            essay: Essay,
            known: Set<String>,
        ) {
            unsure = false
            // Ответ с остатком оценок потерялся — остаток с сервера, иначе на экране осталось бы прежнее число.
            if (essay.evaluation != null) repository.refreshQuota()
            when (what) {
                Awaited.Score -> {
                    if (essay.evaluation != null) {
                        repository.forgetDraft(essayId)
                        mutableState.update { it.copy(checking = false) }
                        adopt(essay, draft = null)
                    } else {
                        fail(EssayProblem.ScoringFailed)
                    }
                }

                Awaited.Rewrite -> {
                    val scored = mutableState.value.content as? Content.Scored
                    val evaluation = essay.evaluation ?: scored?.evaluation
                    val checked = essay.rewrites.lastOrNull { it.id !in known }
                    val wasChecking = mutableState.value.checking
                    if (evaluation != null) {
                        mutableState.update { it.copy(content = Content.Scored(essay, evaluation), evaluating = false, checking = false) }
                    }
                    if (checked != null) keepParagraphDrafts(paragraphDrafts - checked.paragraph)
                    when {
                        checked != null -> setStage(Stage.Result(checked.id))
                        wasChecking -> fail(EssayProblem.ScoringFailed)
                        else -> mutableState.update { it.copy(evaluating = false, checking = false) }
                    }
                }
            }
        }

        private fun knownRewrites(): Set<String> =
            (mutableState.value.content as? Content.Scored)
                ?.essay
                ?.rewrites
                ?.map { it.id }
                ?.toSet()
                .orEmpty()

        /**
         * Отметка правки — целая секунда: часы без долей, не раньше отметки сервера + 1 с и прошлой своей. Буквы до отправки
         * делят отметку и не уводят её вперёд часов; текст после отправки хранилище кладёт хотя бы на секунду позже
         * отправленного (EssayDraftStore.remember) — так отметки отправок растут, и запоздавший запрос не затрёт свежий.
         */
        private fun nextMark(): Long {
            val now = clock.millis()
            return maxOf(now - Math.floorMod(now, SECOND_MS), serverFloor, lastSavedAt)
        }

        private fun showBody(value: String) {
            body = value
            words = countWords(value)
        }

        private fun startTicking() {
            if (ticking?.isActive == true) return
            ticking = viewModelScope.launch { ticker.ticks().collect { tick() } }
        }

        private fun stopTicking() {
            ticking?.cancel()
            mutableTimer.value = null
        }

        /**
         * Раз в секунду: таймер и автосохранение примерно раз в две секунды, пока текст меняется (как веб, EssayPart). Пока
         * эссе удаляется, автосохранение ждёт, как и остальные отправки (writes): сохранение рядом с DELETE могло бы прийти
         * на сервер после него. Не удалилось — dirty цел, набранное уходит следующим тиком.
         */
        private fun tick() {
            val now = clock.instant()
            startedAt?.let { mutableTimer.value = Timer(timeLeft(it, now)) }
            if (writes() && dirty && !mutableState.value.evaluating && now.toEpochMilli() - lastSentAt >= SAVE_EVERY_MS) {
                lastSentAt = now.toEpochMilli()
                dirty = false
                repository.flush(essayId)
            }
        }

        // ---------- Оценка и правка абзаца (X10, вариант Б) ----------

        /** «Переписать абзац»: по умолчанию — абзац первого совета (решение Даши 09.12.2026). */
        fun startRewrite() {
            val scored = mutableState.value.content as? Content.Scored ?: return
            if (scored.readOnly) return
            selectParagraph(defaultParagraph(scored))
        }

        fun selectParagraph(paragraph: Int) {
            val scored = mutableState.value.content as? Content.Scored ?: return
            val text = essayParagraphs(scored.essay.body).getOrNull(paragraph) ?: return
            editText = paragraphDrafts[paragraph] ?: text
            setStage(Stage.Edit(paragraph))
        }

        /**
         * Правка — один абзац: перенос строки стал бы новым абзацем, а сервер принимает ровно один. Пока абзац проверяется,
         * правка не принимается: ответ заменил бы набранное.
         */
        fun editParagraph(text: String) {
            val edit = mutableState.value.stage as? Stage.Edit ?: return
            if (mutableState.value.checking) return
            val value = text.replace('\n', ' ').replace('\r', ' ').take(PARAGRAPH_MAX_LENGTH)
            editText = value
            keepParagraphDrafts(paragraphDrafts + (edit.paragraph to value))
            if (mutableState.value.problem != null) mutableState.update { it.copy(problem = null) }
        }

        /**
         * Проверить можно изменённый непустой абзац. Изменённый — не только пробелами: тот же текст сервер отвергает (400),
         * и случайное нажатие не должно уходить запросом.
         */
        fun canCheck(): Boolean {
            val scored = mutableState.value.content as? Content.Scored ?: return false
            val edit = mutableState.value.stage as? Stage.Edit ?: return false
            val text = normalizeSpaces(editText)
            val original = essayParagraphs(scored.essay.body).getOrNull(edit.paragraph)?.let(::normalizeSpaces)
            return text.isNotEmpty() && text != original
        }

        fun check() {
            val scored = mutableState.value.content as? Content.Scored ?: return
            val edit = mutableState.value.stage as? Stage.Edit ?: return
            if (mutableState.value.checking || !canCheck()) return
            mutableState.update { it.copy(checking = true, problem = null) }
            viewModelScope.launch {
                if (unsure && !confirmed(Awaited.Rewrite)) return@launch
                when (val result = repository.rewrite(essayId, edit.paragraph, editText.trim())) {
                    is EssayResult.Ok -> {
                        val rewritten = result.value
                        // Проверенный абзац уже в тексте сервера: его правка больше не нужна.
                        keepParagraphDrafts(paragraphDrafts - edit.paragraph)
                        val essay = scored.essay.copy(body = rewritten.body, rewrites = scored.essay.rewrites + rewritten.rewrite)
                        mutableState.update { it.copy(content = scored.copy(essay = essay), checking = false) }
                        setStage(Stage.Result(rewritten.rewrite.id))
                    }

                    is EssayResult.Failed -> {
                        afterRefusal(result.problem, Awaited.Rewrite)
                    }
                }
            }
        }

        /** Открыть проверку абзаца из списка проверенных. */
        fun showRewrite(rewriteId: String) {
            val scored = mutableState.value.content as? Content.Scored ?: return
            if (scored.essay.rewrites.any { it.id == rewriteId }) setStage(Stage.Result(rewriteId))
        }

        /** «Назад» внутри оценки: из правки и «было — стало» — к оценке. false — этап уже оценка, экран закрывается. */
        fun back(): Boolean {
            if (mutableState.value.stage == Stage.Score) return false
            setStage(Stage.Score)
            return true
        }

        fun rewrite(id: String): EssayRewrite? =
            (mutableState.value.content as? Content.Scored)?.essay?.rewrites?.firstOrNull { it.id == id }

        private fun setStage(stage: Stage) {
            mutableState.update { it.copy(stage = stage, problem = null) }
            saveStage(stage)
        }

        private fun keepParagraphDrafts(drafts: Map<Int, String>) {
            paragraphDrafts = drafts
            savedState[EDIT_DRAFTS] = ApiJson.encodeToString(DRAFTS, drafts)
        }

        /** Правки абзацев до смерти процесса; запись не читается (другая версия приложения) — правок нет. */
        private fun restoredDrafts(): Map<Int, String> =
            savedState.get<String>(EDIT_DRAFTS)?.let { saved ->
                try {
                    ApiJson.decodeFromString(DRAFTS, saved)
                } catch (_: IllegalArgumentException) {
                    // SerializationException — его подкласс. Необязательный фон: правка абзаца ещё не ушла на сервер,
                    // потерять её после обновления приложения — не ошибка для отчёта.
                    null
                }
            } ?: emptyMap()

        private fun saveStage(stage: Stage) {
            savedState[STAGE] =
                when (stage) {
                    Stage.Score -> SCORE
                    is Stage.Edit -> "$EDIT${stage.paragraph}"
                    is Stage.Result -> "$RESULT${stage.rewriteId}"
                }
        }

        private fun restoredStage(): Stage {
            val saved = savedState.get<String>(STAGE) ?: return Stage.Score
            return when {
                saved.startsWith(EDIT) -> saved.removePrefix(EDIT).toIntOrNull()?.let { Stage.Edit(it) } ?: Stage.Score
                saved.startsWith(RESULT) -> Stage.Result(saved.removePrefix(RESULT))
                else -> Stage.Score
            }
        }

        /** Этап после смерти процесса: абзаца или проверки в пришедшем эссе может уже не быть. */
        private fun validStage(
            stage: Stage,
            scored: Content.Scored,
        ): Stage =
            when (stage) {
                Stage.Score -> {
                    stage
                }

                is Stage.Edit -> {
                    stage.takeIf { !scored.readOnly && it.paragraph in essayParagraphs(scored.essay.body).indices }
                        ?: Stage.Score
                }

                is Stage.Result -> {
                    stage.takeIf { r -> scored.essay.rewrites.any { it.id == r.rewriteId } } ?: Stage.Score
                }
            }

        // ---------- Удаление эссе тренировки (#78) ----------

        /**
         * Корзина в шапке: окно подтверждения; пустой черновик без оценки (текст пуст и на сервере, и на устройстве) —
         * удаляется сразу, терять в нём нечего (решение Даши 14.12.2026).
         */
        fun requestDelete() {
            val s = mutableState.value
            if (!s.canDelete || s.deletion.busy) return
            val writing = s.content as? Content.Writing
            if (writing != null && body.isBlank() && writing.essay.body.isBlank()) {
                confirmDelete()
            } else {
                mutableState.update { it.copy(deletion = Deletion(asking = true)) }
            }
        }

        /** «Удалить» в окне (и повтор после отказа). Удалено или уже не было (404 not_found) — экран закрывается. */
        fun confirmDelete() {
            val s = mutableState.value
            if (!s.canDelete || s.deletion.busy) return
            mutableState.update { it.copy(deletion = it.deletion.copy(busy = true, problem = null)) }
            viewModelScope.launch {
                when (val result = repository.delete(essayId)) {
                    is EssayResult.Ok -> {
                        awaiting?.cancel()
                        stopTicking()
                        dirty = false
                        mutableState.update { it.copy(deletion = Deletion(done = true)) }
                    }

                    // Не удалилось — причина в том же окне; у пустого черновика окно открывается только теперь.
                    is EssayResult.Failed -> {
                        mutableState.update { it.copy(deletion = Deletion(asking = true, problem = result.problem)) }
                    }
                }
            }
        }

        /** «Отмена» или «Назад»: пока запрос в пути, окно не закрывается — ответ показал бы причину уже без него. */
        fun dismissDelete() {
            if (mutableState.value.deletion.busy) return
            mutableState.update { it.copy(deletion = Deletion()) }
        }

        override fun onCleared() {
            // Ушли с письма: последнее набранное уходит в фоне приложения.
            if (writes()) repository.flush(essayId)
        }

        private companion object {
            const val SAVE_EVERY_MS = 2_000L

            /** Шаг над отметкой сервера: она приходит с точностью до секунды. */
            const val SECOND_MS = 1_000L

            /** Как часто спрашивать эссе, пока сервер оценивает. */
            val POLL_EVERY: Duration = Duration.ofSeconds(3)

            /** Сколько ждать: оценка на сервере идёт до трёх минут, с запасом на дорогу. */
            val AWAIT_MAX: Duration = Duration.ofSeconds(200)
            const val STAGE = "essay.stage"
            const val EDIT_DRAFTS = "essay.paragraphDrafts"
            val DRAFTS = MapSerializer(Int.serializer(), String.serializer())
            const val SCORE = "score"
            const val EDIT = "edit:"
            const val RESULT = "result:"
        }
    }

/** Абзац первого совета, если он есть в тексте; иначе первый. */
fun defaultParagraph(scored: EssayViewModel.Content.Scored): Int {
    val count = essayParagraphs(scored.essay.body).size
    return scored.evaluation.tips
        .firstOrNull()
        ?.paragraph
        ?.takeIf { it in 0 until count } ?: 0
}

/** Время договора (date-time RFC 3339, с «Z» или смещением); не разобралось — null. */
fun parseTime(value: String): Instant? =
    try {
        OffsetDateTime.parse(value).toInstant()
    } catch (_: DateTimeParseException) {
        null
    }
