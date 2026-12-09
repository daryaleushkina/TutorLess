package dev.greprepapp.app.feature.essay

import dev.greprepapp.api.ApiJson
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.PersonalData
import kotlinx.serialization.Serializable
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/**
 * Черновик эссе на устройстве: текст и когда его набрали (часы устройства — по ним сервер выбирает самый поздний текст,
 * saveEssay), и до какой правки сервер его уже получил. Пока sentAtMillis < savedAtMillis, текст есть только здесь.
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
 * секунды, поэтому набранное без сети или перед тем, как система закрыла приложение, не теряется. Эссе — личный текст
 * входа: выход и новый вход его стирают (PersonalData). Файл — на эссе, имя — хэш id: id приходит с сервера и в путь как
 * есть не попадает.
 */
class EssayDraftStore(
    directory: File,
    private val reporter: ClientErrorReporter,
) : PersonalData {
    private val folder = File(directory, FOLDER)
    private val drafts = HashMap<String, EssayDraft>()
    private val unwritten = HashSet<String>()
    private var loaded = false

    /** Прочитать сохранённое; повторный вызов ничего не делает. Чтение — на диспетчере ввода-вывода. */
    @Synchronized
    fun load() {
        if (loaded) return
        loaded = true
        folder.listFiles { file -> file.name.endsWith(SUFFIX) }?.forEach { file ->
            try {
                val draft = ApiJson.decodeFromString(EssayDraft.serializer(), file.readText())
                if (file.name == fileName(draft.essayId)) drafts[draft.essayId] = draft else file.delete()
            } catch (failure: IOException) {
                reporter.report("essay draft read failed: ${failure.javaClass.simpleName}", route = ROUTE)
            } catch (failure: IllegalArgumentException) {
                // SerializationException — его подкласс: порча или старый формат. Удаляется с отчётом: сервер получал текст
                // каждые две секунды, потеряться могли только последние.
                file.delete()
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
     * затирает поздний. На диск его кладёт persist.
     */
    @Synchronized
    fun remember(
        essayId: String,
        body: String,
        savedAtMillis: Long,
    ) {
        load()
        val old = drafts[essayId]
        if (old != null && old.savedAtMillis > savedAtMillis) return
        drafts[essayId] = EssayDraft(essayId, body, savedAtMillis, sentAtMillis = old?.sentAtMillis ?: 0)
        unwritten += essayId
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

    /** Сервер принял текст, набранный к savedAtMillis. */
    @Synchronized
    fun markSent(
        essayId: String,
        savedAtMillis: Long,
    ) {
        load()
        val old = drafts[essayId] ?: return
        if (old.sentAtMillis >= savedAtMillis) return
        drafts[essayId] = old.copy(sentAtMillis = savedAtMillis)
        unwritten -= essayId
        write(drafts.getValue(essayId))
    }

    /** Эссе больше не правится (оценено, пробник, его нет): черновик не нужен. */
    @Synchronized
    fun remove(essayId: String) {
        load()
        drafts.remove(essayId)
        unwritten -= essayId
        File(folder, fileName(essayId)).let { if (it.exists() && !it.delete()) it.writeText("") }
    }

    @Synchronized
    override fun clear() {
        drafts.clear()
        unwritten.clear()
        loaded = true
        // Не стёрся файл — затереть пустым: пустой черновик не читается и при следующем чтении удаляется.
        folder.listFiles()?.forEach { if (!it.delete()) it.writeText("") }
    }

    private fun write(draft: EssayDraft) {
        folder.mkdirs()
        val target = File(folder, fileName(draft.essayId))
        val tmp = File(folder, target.name + ".tmp")
        tmp.writeText(ApiJson.encodeToString(EssayDraft.serializer(), draft))
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw IOException("essay draft rename failed")
        }
    }

    private fun fileName(essayId: String): String =
        MessageDigest
            .getInstance("SHA-256")
            .digest(essayId.toByteArray())
            .joinToString("") { "%02x".format(it) } + SUFFIX

    companion object {
        private const val FOLDER = "essays"
        private const val SUFFIX = ".json"
        const val ROUTE = "essay"
    }
}
