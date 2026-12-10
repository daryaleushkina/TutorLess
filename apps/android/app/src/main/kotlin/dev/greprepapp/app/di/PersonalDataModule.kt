package dev.greprepapp.app.di

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import dev.greprepapp.app.core.session.PersonalData
import dev.greprepapp.app.feature.essay.EssayDraftStore
import dev.greprepapp.app.feature.shell.ShellCache
import dev.greprepapp.app.feature.theory.TheoryStore
import dev.greprepapp.app.feature.training.TrainingStore

/**
 * Что стирается при выходе. Отдельно от AppModule, который сценарные тесты подменяют целиком: так сценарии
 * проверяют тот же список, что работает в бою, — забытая здесь строка оставила бы данные прошлого человека.
 */
@Module
@InstallIn(SingletonComponent::class)
interface PersonalDataModule {
    @Binds
    @IntoSet
    fun shellIsPersonal(cache: ShellCache): PersonalData

    @Binds
    @IntoSet
    fun trainingsArePersonal(store: TrainingStore): PersonalData

    // Теория — платный контент входа: выход и новый вход не оставляют её на устройстве.
    @Binds
    @IntoSet
    fun theoryIsPersonal(store: TheoryStore): PersonalData

    // Текст эссе — личный: выход и новый вход не оставляют черновики на устройстве.
    @Binds
    @IntoSet
    fun essayDraftsArePersonal(store: EssayDraftStore): PersonalData
}
