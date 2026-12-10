package dev.greprepapp.app.di

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dev.greprepapp.api.ApiResult
import dev.greprepapp.api.GrePrepApi
import dev.greprepapp.api.apiCall
import dev.greprepapp.api.apiCallNoContent
import dev.greprepapp.api.apis.AccountApi
import dev.greprepapp.api.apis.AuthApi
import dev.greprepapp.api.apis.EssaysApi
import dev.greprepapp.api.apis.PublicApi
import dev.greprepapp.api.apis.TheoryApi
import dev.greprepapp.api.apis.TrainingsApi
import dev.greprepapp.app.core.AppConfig
import dev.greprepapp.app.core.session.AccountResolver
import dev.greprepapp.app.core.session.ServerSignOut
import dev.greprepapp.app.core.session.TokenHolder
import dev.greprepapp.app.feature.essay.EssayScoring
import dev.greprepapp.app.feature.signin.LocalizedAuthApi
import dev.greprepapp.app.feature.signin.SignInLocale
import okhttp3.OkHttpClient
import java.time.Duration
import javax.inject.Singleton

/** Сроки запросов: телефон в метро ждёт ответа не дольше, чем человек готов смотреть на крутилку. */
private val CONNECT_TIMEOUT: Duration = Duration.ofSeconds(10)
private val CALL_TIMEOUT: Duration = Duration.ofSeconds(30)

/** Оценка эссе: сервер ждёт модель до 75 с (срок вызова на сервере), с запасом на дорогу — 90. */
private val SCORING_TIMEOUT: Duration = Duration.ofSeconds(90)

private const val AUTHORIZATION = "Authorization"

/**
 * Сеть: OkHttp, клиент договора и его части. Отдельно от AppModule, чтобы сценарные тесты подменяли
 * устройство (хранилища, сеть, адрес сервера), а запросы шли тем же кодом, что в бою.
 */
@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {
    /** Без токена: на нём уходит «выйти» с явным заголовком и строятся остальные клиенты. */
    @Provides
    @Singleton
    fun baseClient(): OkHttpClient =
        OkHttpClient
            .Builder()
            .connectTimeout(CONNECT_TIMEOUT)
            .callTimeout(CALL_TIMEOUT)
            .build()

    @Provides
    @Singleton
    fun api(
        base: OkHttpClient,
        holder: TokenHolder,
        config: AppConfig,
    ): GrePrepApi = GrePrepApi(config.apiBaseUrl, authorized(base, holder))

    /**
     * Оценка эссе и проверка абзаца ждут модель: сервер держит вызов до 75 с и доводит оценку, даже если телефон бросил
     * ожидание. Свой клиент с долгим сроком — только для них; остальные запросы эссе живут по общим срокам.
     */
    @Provides
    @Singleton
    @EssayScoring
    fun scoringEssaysApi(
        base: OkHttpClient,
        holder: TokenHolder,
        config: AppConfig,
    ): EssaysApi =
        GrePrepApi(
            config.apiBaseUrl,
            authorized(base, holder)
                .newBuilder()
                .callTimeout(SCORING_TIMEOUT)
                .readTimeout(SCORING_TIMEOUT)
                // OkHttp сам повторяет запрос, когда соединение оборвалось, — и POST тоже. Оценка, которую сервер уже
                // провёл, ушла бы второй раз и потратила вторую оценку; потерянный ответ ждёт экран (getEssay).
                .retryOnConnectionFailure(false)
                .build(),
        ).essays

    private fun authorized(
        base: OkHttpClient,
        holder: TokenHolder,
    ): OkHttpClient =
        base
            .newBuilder()
            .addInterceptor { chain ->
                // Заголовок — у всех запросов: и теория не отдаёт мини-проверки видов, которых приложение не умеет.
                val request =
                    chain
                        .request()
                        .newBuilder()
                        .header(
                            "X-Training-Capabilities",
                            dev.greprepapp.app.feature.training.TrainingRepository.CAPABILITIES,
                        ).build()
                val token = holder.token
                if (token.isNullOrEmpty() || request.header(AUTHORIZATION) != null) {
                    chain.proceed(request)
                } else {
                    chain.proceed(request.newBuilder().header(AUTHORIZATION, "Bearer $token").build())
                }
            }.build()

    @Provides
    fun accountResolver(api: GrePrepApi): AccountResolver =
        AccountResolver {
            when (val result = apiCall { api.account.getMe() }) {
                is ApiResult.Ok -> ApiResult.Ok(result.value.id)
                is ApiResult.Failed -> result
            }
        }

    // Экраны получают только свою часть договора — в тестах её легко подменить.
    @Provides
    fun accountApi(api: GrePrepApi): AccountApi = api.account

    @Provides
    fun authApi(
        api: GrePrepApi,
        locale: SignInLocale,
    ): AuthApi = LocalizedAuthApi(api.auth, locale)

    @Provides
    fun publicApi(api: GrePrepApi): PublicApi = api.public

    @Provides
    fun trainingsApi(api: GrePrepApi): TrainingsApi = api.trainings

    @Provides
    fun theoryApi(api: GrePrepApi): TheoryApi = api.theory

    @Provides
    fun essaysApi(api: GrePrepApi): EssaysApi = api.essays

    @Provides
    @Singleton
    fun serverSignOut(
        base: OkHttpClient,
        config: AppConfig,
    ): ServerSignOut =
        ServerSignOut { token ->
            val api =
                GrePrepApi(
                    config.apiBaseUrl,
                    base
                        .newBuilder()
                        .addInterceptor { chain ->
                            chain.proceed(
                                chain
                                    .request()
                                    .newBuilder()
                                    .header(AUTHORIZATION, "Bearer $token")
                                    .build(),
                            )
                        }.build(),
                )
            // Необязательный фон: на устройстве человек уже вышел, сервер — уборка; не дошло — сессия истечёт.
            apiCallNoContent { api.auth.signOut() }
        }
}
