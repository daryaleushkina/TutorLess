package dev.greprepapp.app.feature.theory

import dev.greprepapp.api.ApiJson
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.PersonalData
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import java.io.File
import java.io.IOException
import java.security.MessageDigest

@Serializable
internal data class StoredTheory(
    val savedAtMillis: Long,
    val article: TheoryArticle,
)

/**
 * Статьи теории на устройстве: открытая статья читается и без сети, а строка «Тема: … · теория N мин» знает минуты
 * без запроса. Теория — платный контент того же входа, что и тренировки, поэтому выход и новый вход стирают её
 * (PersonalData), как и тренировки. Файл — на статью, имя — хэш темы: id темы приходит с сервера и в путь как есть
 * не попадает. Хранится не больше MAX_ARTICLES последних — тем всего несколько десятков, но предел держит диск.
 */
class TheoryStore(
    directory: File,
    private val reporter: ClientErrorReporter,
) : PersonalData {
    private val folder = File(directory, FOLDER)
    private val articles = LinkedHashMap<String, StoredTheory>()
    private var loaded = false
    private val mutableMinutes = MutableStateFlow<Map<String, Int>>(emptyMap())

    /** Минуты статей, которые уже лежат на устройстве, — по id темы. */
    val minutes: StateFlow<Map<String, Int>> = mutableMinutes.asStateFlow()

    /** Прочитать сохранённое; повторный вызов ничего не делает. Чтение — на диспетчере ввода-вывода. */
    @Synchronized
    fun load() {
        if (loaded) return
        loaded = true
        folder.listFiles { file -> file.name.endsWith(SUFFIX) }?.forEach { file ->
            try {
                val stored = ApiJson.decodeFromString(StoredTheory.serializer(), file.readText())
                if (file.name == fileName(stored.article.topicId)) articles[stored.article.topicId] = stored else file.delete()
            } catch (failure: IOException) {
                reporter.report("theory cache read failed: ${failure.javaClass.simpleName}", route = ROUTE)
            } catch (failure: SerializationException) {
                // Старый формат или порча: копия лишняя, статья скачается заново.
                file.delete()
                reporter.report("theory cache unreadable: ${failure.javaClass.simpleName}", route = ROUTE)
            } catch (failure: IllegalArgumentException) {
                file.delete()
                reporter.report("theory cache invalid: ${failure.javaClass.simpleName}", route = ROUTE)
            }
        }
        publish()
    }

    @Synchronized
    fun get(topicId: String): TheoryArticle? {
        load()
        return articles[topicId]?.article
    }

    /** Сохранить свежую статью. Сбой записи бросается вызывающему: он решает, что из этого важно. */
    @Synchronized
    fun put(
        article: TheoryArticle,
        nowMillis: Long,
    ) {
        load()
        folder.mkdirs()
        val stored = StoredTheory(nowMillis, article)
        val target = File(folder, fileName(article.topicId))
        val tmp = File(folder, target.name + ".tmp")
        tmp.writeText(ApiJson.encodeToString(StoredTheory.serializer(), stored))
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw IOException("theory cache rename failed")
        }
        articles[article.topicId] = stored
        // Лишние — самые давние по времени сохранения.
        articles.values
            .sortedByDescending { it.savedAtMillis }
            .drop(MAX_ARTICLES)
            .forEach { old -> remove(old.article.topicId) }
        publish()
    }

    /** Статьи больше нет или прав на неё нет: копия на устройстве не должна её пережить. */
    @Synchronized
    fun remove(topicId: String) {
        load()
        articles.remove(topicId)
        File(folder, fileName(topicId)).delete()
        publish()
    }

    @Synchronized
    override fun clear() {
        articles.clear()
        loaded = true
        // Не стёрся файл — затереть пустым: пустая копия не читается и при следующем чтении удаляется.
        folder.listFiles()?.forEach { if (!it.delete()) it.writeText("") }
        publish()
    }

    private fun publish() {
        mutableMinutes.value = articles.mapValues { it.value.article.minutes }
    }

    private fun fileName(topicId: String): String =
        MessageDigest
            .getInstance("SHA-256")
            .digest(topicId.toByteArray())
            .joinToString("") { "%02x".format(it) } + SUFFIX

    companion object {
        const val MAX_ARTICLES = 40
        private const val FOLDER = "theory"
        private const val SUFFIX = ".json"
        const val ROUTE = "theory"
    }
}
