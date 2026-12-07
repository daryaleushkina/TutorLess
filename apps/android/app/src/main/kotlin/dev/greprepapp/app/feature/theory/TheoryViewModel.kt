package dev.greprepapp.app.feature.theory

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.api.models.Question
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.app.core.NetworkStatus
import dev.greprepapp.app.feature.training.Response
import dev.greprepapp.app.feature.training.ResponseEdit
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.emptyResponse
import dev.greprepapp.app.feature.training.isComplete
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * Страница теории (макет R18): статья с сервера, а без сети — копия с устройства (не раньше ответа сервера: статью
 * могли снять или закрыть); язык RU/EN; мини-проверки. Ответ
 * мини-проверки проверяется на устройстве теми же правилами, что в тренировке, и никуда не уходит: ни на сервер, ни
 * в статистику (договор, TheoryBlock.question).
 */
@HiltViewModel(assistedFactory = TheoryViewModel.Factory::class)
class TheoryViewModel
    @AssistedInject
    constructor(
        @Assisted private val topicId: String,
        private val repository: TheoryRepository,
        network: NetworkStatus,
    ) : ViewModel() {
        @AssistedFactory
        interface Factory {
            fun create(topicId: String): TheoryViewModel
        }

        sealed interface Content {
            data object Loading : Content

            /** offline — сети нет, на экране копия с устройства. */
            data class Ready(
                val article: TheoryArticle,
                val offline: Boolean = false,
            ) : Content

            data object Missing : Content

            data class Unavailable(
                val problem: TrainingProblem,
            ) : Content
        }

        /** Мини-проверка: ответ на экране, проверен ли он и открыт ли «Почему не …?». */
        data class Check(
            val response: Response,
            val revealed: Boolean = false,
            val whyNotOpen: Boolean = false,
            val limitHit: Boolean = false,
        )

        data class UiState(
            val content: Content = Content.Loading,
            /** Язык статьи; null — как интерфейс. */
            val english: Boolean? = null,
            val checks: Map<String, Check> = emptyMap(),
        ) {
            fun check(question: Question): Check = checks[question.id] ?: Check(emptyResponse(question))
        }

        private val mutableState = MutableStateFlow(UiState())
        val state: StateFlow<UiState> = mutableState.asStateFlow()
        private var loading: Job? = null

        init {
            load()
            // Сеть вернулась — статья догружается сама, как главная (PRODUCT.md, «Operating Context»).
            viewModelScope.launch {
                network.isOnline.filter { it }.collect {
                    val content = mutableState.value.content
                    if ((content is Content.Unavailable && content.problem == TrainingProblem.Offline) ||
                        (content is Content.Ready && content.offline)
                    ) {
                        load()
                    }
                }
            }
        }

        fun load() {
            if (loading?.isActive == true) return
            loading =
                viewModelScope.launch {
                    val content =
                        when (val fetched = repository.fetch(topicId)) {
                            is TheoryFetch.Loaded -> {
                                Content.Ready(fetched.article)
                            }

                            TheoryFetch.Missing -> {
                                Content.Missing
                            }

                            TheoryFetch.Closed -> {
                                Content.Unavailable(TrainingProblem.Failed)
                            }

                            is TheoryFetch.Failed -> {
                                val shown = (mutableState.value.content as? Content.Ready)?.article
                                when {
                                    fetched.problem == TrainingProblem.Offline -> {
                                        (shown ?: repository.cached(topicId))?.let { Content.Ready(it, offline = true) }
                                            ?: Content.Unavailable(TrainingProblem.Offline)
                                    }

                                    // Уже показанную статью временный сбой не убирает: её только не удалось освежить.
                                    shown != null -> {
                                        Content.Ready(shown, offline = (mutableState.value.content as Content.Ready).offline)
                                    }

                                    else -> {
                                        Content.Unavailable(fetched.problem)
                                    }
                                }
                            }
                        }
                    mutableState.update { it.copy(content = content) }
                }
        }

        fun setEnglish(english: Boolean) = mutableState.update { it.copy(english = english) }

        /** Правка ответа — тем же компонентом, что в тренировке; после проверки ответ не меняется. */
        fun edit(
            questionId: String,
            edit: ResponseEdit,
        ) = updateCheck(questionId) { _, check ->
            if (check.revealed) {
                check
            } else {
                val change = edit(check.response)
                check.copy(response = change.response, limitHit = change.limitHit)
            }
        }

        fun check(questionId: String) =
            updateCheck(questionId) { question, check ->
                if (check.response.isComplete(question)) check.copy(revealed = true, limitHit = false) else check
            }

        fun toggleWhyNot(questionId: String) = updateCheck(questionId) { _, check -> check.copy(whyNotOpen = !check.whyNotOpen) }

        private fun updateCheck(
            questionId: String,
            change: (Question, Check) -> Check,
        ) = mutableState.update { s ->
            val question = (s.content as? Content.Ready)?.article?.let { questionOf(it, questionId) } ?: return@update s
            s.copy(checks = s.checks + (questionId to change(question, s.check(question))))
        }

        private fun questionOf(
            article: TheoryArticle,
            questionId: String,
        ): Question? =
            article.sections
                .flatMap { it.blocks }
                .firstOrNull { it.kind == TheoryKind.CHECK && it.question?.id == questionId }
                ?.question
    }
