package dev.greprepapp.app.feature.essay

import dev.greprepapp.api.ApiJson
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.PersonalData
import kotlinx.serialization.Serializable
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/**
 * Черновик эссе на устройстве: текст, которого сервер ещё не принял, и когда его набрали (часы устройства — по ним сервер
 * выбирает самый поздний текст, saveEssay). Принятый текст на устройстве не хранится (#107): его черновик стирается.
 * sentAtMillis — отметка принятого текста, её писали только прежние выпуски: файл, где она не меньше savedAtMillis
 * («дошло»), стирается при чтении, а у неотправленного она остаётся нижней границей следующей отметки (remember).
 */
@Serializable
data class EssayDraft(
    val essayId: String,
    val body: String,
    val savedAtMillis: Long,
    val sentAtMillis: Long = 0,
) {
    val unsent: Boolean get() = sentAtMillis < savedAtMillis
}

/**
 * Черновики эссе (X9): текст попадает в память сразу при наборе и следом — на диск, на сервер — примерно раз в две
 * секунды, поэтому набранное без сети или перед тем, как система закрыла приложение, не теряется. На устройстве лежит
 * только то, чего сервер ещё не принял (#107, решение Даши 14.12.2026, как у веба): текст эссе — личные данные, и копия
 * дошедшего лежала бы до выхода, даже если эссе удалили на другом устройстве. Эссе — личный текст входа: выход его стирает, вход другого человека — тоже (PersonalData). 401 не стирает: неотправленный текст ждёт, пока
 * тот же человек войдёт снова, — как тренировки (TrainingStore, решение Даши 09.10.2026, #25). Чей текст — owner: id
 * человека и SHA-256 токена. Файл — на эссе, имя — хэш id: id приходит с сервера и в путь как есть не попадает.
 */
class EssayDraftStore(
    directory: File,
    private val reporter: ClientErrorReporter,
) : PersonalData {
    private val folder = File(directory, FOLDER)
    private val ownerFile = File(folder, OWNER_FILE)
    private val drafts = HashMap<String, EssayDraft>()
    private val unwritten = HashSet<String>()

    /**
     * Отметка текста, ушедшего на сервер последним (ответа могло ещё не быть): набранное после — позже неё. Переживает
     * стирание принятого черновика (markSent): следующий набор всё равно ляжет хотя бы на секунду позже принятого.
     */
    private val sending = HashMap<String, Long>()
    private var owner: Owner? = null
    private var loaded = false

    @Serializable
    private data class Owner(
        val id: String,
        val credentialHash: String,
    )

    /** Прочитать сохранённое; повторный вызов ничего не делает. Чтение — на диспетчере ввода-вывода. */
    @Synchronized
    fun load() {
        if (loaded) return
        loaded = true
        owner = readOwner()
        // Временный файл записи, прерванной гибелью процесса: черновик в нём не читается, а текст в нём личный.
        folder.listFiles { file -> file.name.endsWith(TMP) }?.forEach(::erase)
        folder.listFiles { file -> file.name.endsWith(SUFFIX) }?.forEach { file ->
            // Пустой — затёртый erase, когда удалить не вышло: текста в нём нет, отчёт не нужен.
            if (file.length() == 0L) {
                erase(file)
                return@forEach
            }
            try {
                val draft = ApiJson.decodeFromString(EssayDraft.serializer(), file.readText())
                // Принятый сервером текст прежние выпуски хранили с отметкой «дошло»: он уже на сервере (#107).
                if (file.name == fileName(draft.essayId) && draft.unsent) drafts[draft.essayId] = draft else erase(file)
            } catch (failure: IOException) {
                reporter.report("essay draft read failed: ${failure.javaClass.simpleName}", route = ROUTE)
            } catch (failure: IllegalArgumentException) {
                // SerializationException — его подкласс: порча или старый формат. Удаляется с отчётом: сервер получал текст
                // каждые две секунды, потеряться могли только последние.
                erase(file)
                reporter.report("essay draft unreadable: ${failure.javaClass.simpleName}", route = ROUTE)
            }
        }
    }

    @Synchronized
    fun get(essayId: String): EssayDraft? {
        load()
        return drafts[essayId]
    }

    /**
     * Новый текст — в память, без диска: зовётся на каждую букву. Более ранний по часам (запись, обогнанная следующей) не
     * затирает поздний. На диск его кладёт persist. Возвращает отметку, с которой текст лёг.
     */
    @Synchronized
    fun remember(
        essayId: String,
        body: String,
        savedAtMillis: Long,
    ): Long {
        load()
        val old = drafts[essayId]
        // Текст после начала отправки — хотя бы на секунду позже отправленного, даже пока ответа нет: сервер хранит целые
        // секунды и равную принимает, так что запрос с той же отметкой затёр бы новый текст, а ответ на прошлый пометил
        // бы его отправленным.
        val sent = maxOf(old?.sentAtMillis ?: 0, sending[essayId] ?: 0)
        val sentFloor = if (sent > 0) sent - Math.floorMod(sent, SECOND_MS) + SECOND_MS else 0
        val mark = maxOf(savedAtMillis, sentFloor)
        if (old != null && old.savedAtMillis > mark) return old.savedAtMillis
        drafts[essayId] = EssayDraft(essayId, body, mark, sentAtMillis = old?.sentAtMillis ?: 0)
        unwritten += essayId
        return mark
    }

    /** Записать на диск то, что в памяти. Сбой записи бросается вызывающему: текст остаётся в памяти и уйдёт на сервер. */
    @Synchronized
    fun persist(essayId: String) {
        if (!unwritten.remove(essayId)) return
        val draft = drafts[essayId] ?: return
        try {
            write(draft)
        } catch (failure: IOException) {
            unwritten += essayId
            throw failure
        }
    }

    /**
     * Черновик уходит на сервер: его отметка запоминается за один шаг с чтением, и всё набранное дальше ляжет позже неё
     * (remember), даже пока ответа нет.
     */
    @Synchronized
    fun startSending(essayId: String): EssayDraft? {
        load()
        val draft = drafts[essayId] ?: return null
        if (draft.unsent) sending[essayId] = maxOf(sending[essayId] ?: 0, draft.savedAtMillis)
        return draft
    }

    /**
     * Сервер принял текст body с отметкой savedAtMillis. Если в черновике всё ещё этот текст, черновик стирается: копия
     * того, что уже на сервере, на устройстве не нужна (#107). Набранное, пока ответ был в пути, остаётся неотправленным
     * и уходит следующим; принятая отметка остаётся в sending, и следующий набор ляжет позже неё (remember).
     */
    @Synchronized
    fun markSent(
        essayId: String,
        savedAtMillis: Long,
        body: String,
    ) {
        load()
        val old = drafts[essayId] ?: return
        if (old.body != body || old.savedAtMillis != savedAtMillis) return
        sending[essayId] = maxOf(sending[essayId] ?: 0, savedAtMillis)
        forget(essayId)
    }

    /** Эссе больше не правится (оценено, пробник, его нет): черновик не нужен. */
    @Synchronized
    fun remove(essayId: String) {
        load()
        sending -= essayId
        forget(essayId)
    }

    /** Стереть черновик из памяти и с диска. */
    private fun forget(essayId: String) {
        drafts.remove(essayId)
        unwritten -= essayId
        for (name in listOf(fileName(essayId), fileName(essayId) + TMP)) File(folder, name).let { if (it.exists()) erase(it) }
    }

    /**
     * Личный текст — с диска. delete() отказывает без исключения: тогда файл затирается пустым (пустой при чтении
     * удаляется), а не удалось и это — отчёт без текста: молча оставить эссе на диске нельзя (внешнее ревью #107).
     */
    private fun erase(file: File) {
        if (file.delete()) return
        try {
            file.writeText("")
        } catch (failure: IOException) {
            reporter.report("essay draft erase failed: ${failure.javaClass.simpleName}", route = ROUTE)
        }
    }

    /** Черновики — того, кто вошёл этим токеном: можно показывать и отправлять без запроса /me. */
    @Synchronized
    override fun isConnected(credential: String): Boolean {
        load()
        return owner?.credentialHash == hash(credential)
    }

    /** 401 — вход кончился, но текст не стирается: тот же человек войдёт и допишет (решение Даши 09.10.2026, #25). */
    override fun expire() = Unit

    /**
     * Вошёл человек ownerId. Другой — черновики прошлого стираются (в отчёт — только число неотправленных, без текста);
     * тот же или первый — остаются и привязываются к новому токену.
     */
    @Synchronized
    override fun connect(
        ownerId: String,
        credential: String,
    ): String? {
        load()
        val previous = owner
        val lost = if (previous != null && previous.id != ownerId) drafts.values.count { it.unsent } else 0
        if (previous != null && previous.id != ownerId) clear()
        val next = Owner(ownerId, hash(credential))
        folder.mkdirs()
        writeFile(ownerFile, ApiJson.encodeToString(Owner.serializer(), next))
        owner = next
        return if (lost > 0) "essay drafts owner changed: lost unsent=$lost" else null
    }

    @Synchronized
    override fun clear() {
        drafts.clear()
        unwritten.clear()
        sending.clear()
        owner = null
        loaded = true
        folder.listFiles()?.forEach(::erase)
    }

    private fun write(draft: EssayDraft) {
        folder.mkdirs()
        writeFile(File(folder, fileName(draft.essayId)), ApiJson.encodeToString(EssayDraft.serializer(), draft))
    }

    /** Через временный файл и переименование: оборванная запись не портит прошлую. */
    private fun writeFile(
        target: File,
        text: String,
    ) {
        val tmp = File(folder, target.name + TMP)
        try {
            tmp.writeText(text)
        } catch (failure: IOException) {
            // Запись оборвалась (кончилось место): кусок текста во временном файле не остаётся (внешнее ревью #107).
            erase(tmp)
            throw failure
        }
        if (!tmp.renameTo(target)) {
            erase(tmp)
            throw IOException("essay draft rename failed")
        }
    }

    /** Владелец черновиков; нет файла или он испорчен — неизвестен: черновики ждут подтверждения /me (connect). */
    private fun readOwner(): Owner? {
        if (!ownerFile.exists()) return null
        return try {
            ApiJson.decodeFromString(Owner.serializer(), ownerFile.readText())
        } catch (failure: IOException) {
            reporter.report("essay drafts owner read failed: ${failure.javaClass.simpleName}", route = ROUTE)
            null
        } catch (failure: IllegalArgumentException) {
            ownerFile.delete()
            reporter.report("essay drafts owner unreadable: ${failure.javaClass.simpleName}", route = ROUTE)
            null
        }
    }

    private fun fileName(essayId: String): String = hash(essayId) + SUFFIX

    private fun hash(value: String): String =
        MessageDigest
            .getInstance("SHA-256")
            .digest(value.toByteArray())
            .joinToString("") { "%02x".format(it) }

    companion object {
        private const val FOLDER = "essays"
        private const val SECOND_MS = 1_000L
        private const val SUFFIX = ".json"
        private const val TMP = ".tmp"

        /** Не .json: файлы черновиков читаются по этому окончанию. */
        private const val OWNER_FILE = "owner.state"
        const val ROUTE = "essay"
    }
}
